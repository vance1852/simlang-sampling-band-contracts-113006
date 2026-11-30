// 合成台架信号与事件流构建。
// 实际采样时刻以源 tick 给出（tick / sourceRate 即秒）；gap 用缺样事件显式表示，
// 回放端不得用插值或零值悄悄填补，等待窗跨越 gap 的输出一律降级。

export function toneMix(tick, sourceRate, mix, phaseOffset = 0) {
  let v = 0;
  for (const { tone, amplitude } of mix) {
    v += amplitude * Math.sin(2 * Math.PI * tone * (tick + phaseOffset) / sourceRate);
  }
  return v;
}

// 按 records.json 的结构生成事件流：
//   gap.span 内的 tick 缺样；continuous 段给出该段的音调混合。
export function buildEventStream({ sourceRate, gapSpans = [], segments = [], tickRange = [0, 24], defaultMix = [], phaseOffset = 0 }) {
  const segByEpoch = new Map(segments.map((s) => [s.epoch, s]));
  const events = [];
  const gapAt = new Map();
  for (const [a, b] of gapSpans) gapAt.set(a, [a, b]);
  for (let tick = tickRange[0]; tick <= tickRange[1]; tick++) {
    if (gapAt.has(tick)) {
      const [a, b] = gapAt.get(tick);
      events.push({ kind: 'gap', span: [a, b], epoch: 1, tick: a });
      tick = b; // 跳过整个缺口
      continue;
    }
    const seg = [...segByEpoch.values()].find((s) => tick >= s.span[0] && tick <= s.span[1]);
    const mix = seg ? seg.mix : defaultMix;
    const epoch = seg ? seg.epoch : 1;
    events.push({
      kind: 'sample',
      tick,
      epoch,
      timeSeconds: tick / sourceRate,
      value: toneMix(tick, sourceRate, mix, phaseOffset),
    });
  }
  return events;
}

// 从 records.json 直接构建回放事件流（1Hz 慢摆 + 5Hz 快速颤动，2~3 tick 缺样）。
export function buildStreamFromRecords(records) {
  const sourceRate = records.rates.source;
  const gapSpans = records.events.filter((e) => e.kind === 'gap').map((e) => e.span);
  const segments = records.continuous.map((c) => ({ epoch: c.epoch, span: c.span, mix: c.mix }));
  const lastTick = Math.max(...records.continuous.map((c) => c.span[1]));
  const defaultMix = records.inputs.map((i) => ({ tone: i.frequency, amplitude: 1 }));
  return buildEventStream({
    sourceRate,
    gapSpans,
    segments,
    tickRange: [0, lastTick],
    defaultMix,
  });
}

// 量化朴素抽取把快颤动看成慢摆的混叠演示：比较两个音调在输出率下的折叠位置。
import { foldFrequency } from '../dsp/bands.mjs';

export function aliasDemo(sourceRate, outputRate, tones) {
  return tones.map((f) => ({
    tone: f,
    foldsTo: foldFrequency(f, outputRate),
  }));
}
