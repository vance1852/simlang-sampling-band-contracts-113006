import test from 'node:test';
import assert from 'node:assert/strict';
import { foldFrequency, aliasImages, contamination, intersect } from '../src/dsp/bands.mjs';

test('频率折叠：5Hz 在 4Hz 输出率下与 1Hz 同相混叠（fixtures 核心事实）', () => {
  assert.equal(foldFrequency(1, 4), 1);
  assert.equal(foldFrequency(5, 4), 1);
  assert.equal(foldFrequency(3, 4), 1);
});

test('镜像：源频带给出基带像与异区像，分区标注正确', () => {
  const images = aliasImages([0, 5], 4);
  const base = images.find((i) => i.zones.length === 1 && i.zones[0] === 0);
  const aliased = images.filter((i) => i.zones.some((z) => z !== 0));
  assert.ok(base, '应存在基带像');
  assert.ok(aliased.length > 0, '12Hz 源的 5Hz 内容在 4Hz 下必有异区镜像');
});

test('污染：异区镜像与保真带相交才报污染，纯基带不报', () => {
  assert.ok(contamination([0, 5], [0, 1], 4).length > 0);
  assert.deepEqual(contamination([0, 2], [0, 2], 5), []);
  assert.deepEqual(intersect([0, 1], [2, 3]), null);
  assert.deepEqual(intersect([0, 2], [1, 3]), [1, 2]);
});
