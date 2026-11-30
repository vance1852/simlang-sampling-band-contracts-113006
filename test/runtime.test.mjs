import test from 'node:test';
import assert from 'node:assert/strict';
import { Player, PolyphasePlayer, NaivePlayer } from '../src/runtime/player.mjs';
import { polyphasePartition } from '../src/dsp/fir.mjs';
import { buildEventStream } from '../src/runtime/signal.mjs';

const h = [0.11, 0.23, 0.37, 0.41, 0.31, 0.19, 0.07]; // 非对称也能验证索引正确性
const M = 3;

function run(phase, taps, events) {
  const full = new Player({ name: 'full', sourceRate: 24, outputRate: 8, phase, M, taps, mode: 'filter' });
  const poly = new PolyphasePlayer({
    name: 'poly', sourceRate: 24, outputRate: 8, phase, M, taps, mode: 'polyphase',
    allBranches: polyphasePartition(taps, M),
  });
  const rows = [];
  for (const e of events) {
    const a = full.push(e);
    const b = poly.push(e);
    if (a) rows.push([a, b]);
  }
  return rows;
}

test('多相重组与整带滤波在全部相位上逐点相等（机器精度）', () => {
  const x = Array.from({ length: 60 }, (_, t) => Math.sin(t * 0.7) + 0.5 * Math.cos(t * 1.3));
  const events = x.map((value, tick) => ({ kind: 'sample', tick, epoch: 1, value }));
  for (const phase of [0, 1, 2]) {
    const rows = run(phase, h, events);
    assert.ok(rows.length > 5);
    for (const [a, b] of rows) {
      assert.ok(Math.abs(a.value - b.value) < 1e-12, `相位 ${phase} tick ${a.tick} 不等`);
      assert.equal(a.trust, b.trust);
    }
  }
});

test('信任状态机：冷启动 warmup → settled；gap 后 crossing → settled', () => {
  const events = buildEventStream({
    sourceRate: 24,
    gapSpans: [[10, 12]],
    tickRange: [0, 30],
    defaultMix: [{ tone: 1, amplitude: 1 }],
  });
  const p = new Player({ name: 'p', sourceRate: 24, outputRate: 8, phase: 0, M: 3, taps: h, mode: 'filter' });
  const states = events.map((e) => p.push(e)).filter(Boolean).map((o) => [o.tick, o.trust]);
  assert.equal(states[0][1], 'warmup');
  assert.ok(states.some(([, t]) => t === 'crossing'), 'gap 后应有 crossing');
  const last = states[states.length - 1];
  assert.equal(last[1], 'settled');
  // crossing 必须出现在 warmup 之后、settled 之前
  const order = states.map(([, t]) => t);
  assert.ok(order.indexOf('crossing') > order.indexOf('warmup'));
  assert.ok(order.lastIndexOf('crossing') < order.lastIndexOf('settled'));
});

test('朴素播放器无滤波历史概念，但不提供任何认证', () => {
  const naive = new NaivePlayer({ name: 'n', sourceRate: 24, outputRate: 8, phase: 0, M: 3 });
  const out = [];
  for (let tick = 0; tick < 9; tick++) {
    const o = naive.push({ kind: 'sample', tick, epoch: 1, value: tick });
    if (o) out.push(o);
  }
  assert.equal(out.length, 3);
  assert.equal(out[0].value, 0); // 直接抓点，无滤波
  assert.ok(out.every((o) => o.trust === 'settled'));
});

test('交接样例：带历史但 gap 清空连续性 → crossing；冷启动同样待观察', () => {
  const donor = new Player({ name: 'd', sourceRate: 24, outputRate: 8, phase: 0, M: 3, taps: h, mode: 'filter' });
  for (let tick = 0; tick < 10; tick++) donor.push({ kind: 'sample', tick, epoch: 1, value: Math.sin(tick) });
  const bundle = donor.exportHandoff(10);
  assert.equal(bundle.window.length, h.length);

  const receiver = Player.fromHandoff(bundle, {
    name: 'r', sourceRate: 24, outputRate: 8, phase: 0, M: 3, taps: h, mode: 'filter',
  });
  receiver.everGapped = true;
  receiver.runLength = 0;
  let first = null;
  for (let tick = 13; tick < 16; tick++) {
    first = receiver.push({ kind: 'sample', tick, epoch: 2, value: Math.sin(tick) }) ?? first;
  }
  assert.ok(first, '相位 0 应在 tick 15 产出');
  assert.equal(first.trust, 'crossing');
});
