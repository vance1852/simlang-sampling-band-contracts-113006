import test from 'node:test';
import assert from 'node:assert/strict';
import {
  frequencyResponse, linearPhase, groupDelay, designLowpass,
  verifyBandSpec, polyphasePartition, resolveTaps,
} from '../src/dsp/fir.mjs';

const anti = () => resolveTaps(['1/(2*sqrt(3))', '1/2', '1/(2*sqrt(3))']);

test('anti 滤波器：1Hz 单位增益、5Hz 零点（fixtures 登记证据）', () => {
  const h = anti();
  assert.ok(Math.abs(frequencyResponse(h, 1, 12).gain - 1) < 1e-12);
  assert.ok(frequencyResponse(h, 5, 12).gain < 1e-12);
  assert.ok(linearPhase(h).symmetric);
  assert.equal(groupDelay(h), 1);
});

test('设计低通：直流增益 1、通带波纹与阻带衰减达标、线性相位', () => {
  const h = designLowpass(24, 2, 64, 4);
  assert.ok(Math.abs(frequencyResponse(h, 0, 24).gain - 1) < 1e-12);
  const v = verifyBandSpec(h, 24, [0, 2], 4);
  assert.ok(v.passOk, `通带波纹 ${v.passRipple}`);
  assert.ok(v.stopOk, `阻带峰值 ${v.maxStopGain}`);
  assert.equal(groupDelay(h), (h.length - 1) / 2);
});

test('多相拆分：分支并集按序还原全部抽头', () => {
  const h = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7];
  const branches = polyphasePartition(h, 3);
  const rebuilt = [];
  for (let k = 0; k < h.length; k++) rebuilt.push(branches[k % 3][Math.floor(k / 3)]);
  assert.deepEqual(rebuilt, h);
});
