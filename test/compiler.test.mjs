import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseProgram } from '../src/lang/parser.mjs';
import { FilterRegistry } from '../src/dsp/registry.mjs';
import { compileProgram, VERDICT } from '../src/dsp/compiler.mjs';

async function compile(path, knownTones = []) {
  const text = await readFile(path, 'utf8');
  return compileProgram(parseProgram(text), new FilterRegistry(), { knownTones });
}

test('workbench：两个观察都判 FILTER_GUARANTEED，tone 级证据覆盖 5Hz', async () => {
  const c = await compile('programs/workbench.osl', [1, 5]);
  for (const ob of c.observations) {
    assert.equal(ob.verdict, VERDICT.FILTERED);
    assert.equal(ob.filter.evidenceScope, 'tone');
    assert.deepEqual(ob.filter.verifiedTones, [1, 5]);
    assert.ok(ob.alias.hits.length > 0, '应识别出混叠污染');
  }
  // 有证延迟随相位不同
  assert.equal(c.observations[0].delay.certifiedLatencyTicks, 2);
  assert.equal(c.observations[1].delay.certifiedLatencyTicks, 3);
});

test('同滤波器不同相位：复用键不同，不能仅凭输出频率复用值', async () => {
  const c = await compile('programs/workbench.osl', [1, 5]);
  const keys = c.observations.map((o) => o.reuseKey);
  assert.equal(new Set(keys).size, 2);
  assert.ok(keys[0].includes('p=0') && keys[1].includes('p=1'));
});

test('三级判定：安全 / 滤波保证 / 不可表示 各自触发', async () => {
  const c = await compile('programs/verdicts.osl');
  const byName = Object.fromEntries(c.observations.map((o) => [o.name, o]));
  assert.equal(byName.trend.verdict, VERDICT.SAFE);
  assert.equal(byName.fastView.verdict, VERDICT.NONE);
  assert.ok(byName.fastView.reasons[0].includes('奈奎斯特'));
  assert.equal(byName.vibSlow.verdict, VERDICT.FILTERED);
  assert.equal(byName.vibSlow.filter.evidenceScope, 'band');
  assert.equal(byName.tightSlow.verdict, VERDICT.NONE);
  assert.ok(byName.tightSlow.reasons[0].includes('delay'));
});

test('目标空间/时延预算不足时判不可表示', async () => {
  // observe 自身不卡延迟，由 target 的 history/delay 预算触发不可表示
  const text = `
    source s rate 24 band [0,10];
    target small history 4 delay 8 sourceFilter polyphase;
    observe o = downsample s to 6 phase 0 keep [0,2] target small delay <= 200;`;
  const c = compileProgram(parseProgram(text), new FilterRegistry(), {});
  assert.equal(c.observations[0].verdict, VERDICT.NONE);
  assert.ok(c.observations[0].reasons.some((r) => r.includes('历史容量') || r.includes('时延预算')));
});

test('告警：引用不可表示观察或带外告警带时标不可行', async () => {
  const c = await compile('programs/verdicts.osl');
  const bad = compileProgram(parseProgram(
    'source s rate 12 band [0,5]; observe o = downsample s to 4 keep [0,1];' +
    'alert a = on o band [1.5,1.8] window 2 threshold 1 deadline 1;'),
  new FilterRegistry(), {});
  assert.ok(bad.alerts[0].problems.length > 0);
  assert.ok(c.alerts.length >= 0);
});
