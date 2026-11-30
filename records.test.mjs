import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("两个源频率在慢采样下同相混叠。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.equal(records.inputs[0].frequency % records.rates.slow, records.inputs[1].frequency % records.rates.slow);
  assert.notEqual(records.events[2].phase,records.events[3].phase);
});
