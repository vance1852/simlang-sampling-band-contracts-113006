import test from 'node:test';
import assert from 'node:assert/strict';
import { replayRecords } from '../src/runtime/replay.mjs';
import { AlertMonitor } from '../src/runtime/alert.mjs';

test('端到端回放：多相与整带相等、信任降级、shown 核对一致', async () => {
  const r = await replayRecords('fixtures');
  // 多相逐点相等
  const groups = {};
  for (const o of r.outputs) {
    const base = o.player.replace(':poly', '');
    (groups[base] ??= []).push(o);
  }
  for (const arr of Object.values(groups)) {
    const full = arr.filter((o) => !o.player.includes(':poly'));
    const poly = arr.filter((o) => o.player.includes(':poly'));
    for (let i = 0; i < Math.min(full.length, poly.length); i++) {
      assert.ok(Math.abs(full[i].value - poly[i].value) < 1e-12);
    }
  }
  // shown 事件核对全部一致
  assert.ok(r.shownAudit.length === 2);
  assert.ok(r.shownAudit.every((a) => a.consistent));
  // 至少有一次非 settled 输出被告警排除
  assert.ok(r.excludedByTrust.length >= 1);
});

test('告警：只吃 settled 输出，回带有效频带与有证延迟', async () => {
  const r = await replayRecords('fixtures');
  const ob = r.compiled.observations.find((o) => o.name === 'slow');
  const spec = { ...r.compiled.alerts[0], deadlineTicks: 2 };
  const monitor = new AlertMonitor(spec, ob);
  const verdicts = r.outputs
    .filter((o) => o.player === 'slow')
    .map((o) => monitor.push(o))
    .filter(Boolean);
  // 每次评估都带有效频带和认证延迟
  for (const v of verdicts) {
    assert.ok(v.effectiveBand);
    assert.ok(v.certifiedDelay.certifiedLatencyTicks !== undefined);
    assert.equal(v.trust, 'settled');
    assert.ok(v.displayDeadlineTick > v.atSourceTick);
  }
});

test('交接演练：gap 前后两条路径都先不可信后 settled，样例带 checksum', async () => {
  const r = await replayRecords('fixtures');
  assert.ok(r.handoff.bundle.checksum.length === 16);
  assert.ok(r.handoff.reusableSamples.length === r.handoff.bundle.tapsLength);
  assert.ok(r.handoff.conclusionsPending.length >= 2);
  const allSettledEventually = r.handoff.pathAWithBundle.at(-1).trust === 'settled'
    && r.handoff.pathBColdStart.at(-1).trust === 'settled';
  assert.ok(allSettledEventually);
});

test('朴素抽取确实把 5Hz 颤动看成 1Hz 慢摆，滤波后区分开', async () => {
  const r = await replayRecords('fixtures');
  assert.deepEqual(r.naiveAlias.map((a) => a.foldsTo), [1, 1]);
  const settledSlow = r.outputs.filter((o) => o.player === 'slow' && o.trust === 'settled');
  // 5Hz 被 anti 零点压制，慢摆输出幅度有界，不会出现朴素抽取的 ±2 叠加
  assert.ok(settledSlow.every((o) => Math.abs(o.value) <= 1.0001));
});
