import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/lang/parser.mjs';
import { FilterRegistry } from '../src/dsp/registry.mjs';
import { compileProgram } from '../src/dsp/compiler.mjs';
import { Player } from '../src/runtime/player.mjs';
import { AlertMonitor, effectiveBand } from '../src/runtime/alert.mjs';

const OSL = `
  source arm rate 12 band [0,5];
  filter anti taps [1/(2*sqrt(3)), 1/2, 1/(2*sqrt(3))];
  observe slow = downsample arm to 4 phase 0 keep [0,1] filter anti;
  alert sway = on slow band [0,1] window 2 threshold 0.8 deadline 2;`;

function setup() {
  const registry = new FilterRegistry();
  const compiled = compileProgram(parseProgram(OSL), registry, { knownTones: [1, 5] });
  const ob = compiled.observations[0];
  const player = new Player({
    name: 'slow', sourceRate: 12, outputRate: 4, phase: 0, M: 3,
    taps: registry.get('anti').taps, mode: 'filter',
  });
  return { compiled, ob, player };
}

test('高幅度慢摆越阈值时告警触发，且只统计 settled 输出', () => {
  const { compiled, ob, player } = setup();
  const monitor = new AlertMonitor(compiled.alerts[0], ob);
  const evaluations = [];
  for (let tick = 0; tick < 24; tick++) {
    const out = player.push({ kind: 'sample', tick, epoch: 1, value: 3 * Math.sin(2 * Math.PI * tick / 12) });
    if (out) {
      const verdict = monitor.push(out);
      if (verdict) evaluations.push(verdict);
    }
  }
  assert.ok(evaluations.length >= 2);
  const firing = evaluations.find((v) => v.fired);
  assert.ok(firing, '应至少触发一次告警');
  assert.equal(firing.trust, 'settled');
  // 固定显示时限
  assert.equal(firing.displayDeadlineTick - firing.atSourceTick, compiled.alerts[0].deadlineTicks);
  // 有效频带与有证延迟随告警回带
  assert.ok(firing.effectiveBand.band);
  assert.equal(firing.certifiedDelay.certifiedLatencyTicks, ob.delay.certifiedLatencyTicks);
});

test('暖机输出被排除在告警之外', () => {
  const { compiled, ob, player } = setup();
  const monitor = new AlertMonitor(compiled.alerts[0], ob);
  // 喂到第一个输出点（tick 0），此时等待窗未填满，输出处于 warmup
  const out = player.push({ kind: 'sample', tick: 0, epoch: 1, value: 5 });
  assert.ok(out);
  monitor.push(out);
  assert.equal(monitor.firings.length, 0);
  assert.ok(monitor.skipped.length >= 1);
});

test('有效频带：band 级证据给整带，tone 级证据只给已验证音调', () => {
  const { ob } = setup();
  const band = effectiveBand(ob);
  assert.equal(band.kind, 'tone');
  assert.deepEqual(band.verifiedTones, [1, 5]);
});
