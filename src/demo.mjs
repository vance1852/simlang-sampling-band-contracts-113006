// 端到端演示：合成机械台架的同一段摆动交给两种播放器。
// 1. 朴素隔点抓取把 5Hz 快速颤动看成 1Hz 慢摆（同相混叠）；
// 2. 编译器三级判定与 tone/band 两种证据；
// 3. 暖机、gap 跨越的信任降级；
// 4. 同滤波器不同相位的两个观察不得复用值；
// 5. 告警的有效频带、有证延迟与固定显示时限；
// 6. 源中断交接样例的复用与待观察标记。
import { readFile } from 'node:fs/promises';
import { replayRecords } from './runtime/replay.mjs';
import { NaivePlayer } from './runtime/player.mjs';
import { buildStreamFromRecords } from './runtime/signal.mjs';
import { foldFrequency } from './dsp/bands.mjs';

export async function demo() {
  const records = JSON.parse(await readFile('fixtures/records.json', 'utf8'));
  const report = await replayRecords('fixtures');
  const events = buildStreamFromRecords(records);

  // 朴素播放器：无滤波直接隔 M 个抓一个，演示混叠。
  const naiveSlow = new NaivePlayer({
    name: 'naive-slow', sourceRate: 12, outputRate: 4, phase: 0, M: 3,
  });
  const naiveOut = events.map((e) => naiveSlow.push(e)).filter(Boolean);

  const lines = [];
  const push = (s = '') => lines.push(s);

  push('=== 合成机械台架观察信号语言（OSL）演示 ===');
  push();
  push('1) 混叠是怎么产生的（内部 12Hz 匀速采样，展示端降到 4Hz）');
  for (const f of records.inputs.map((i) => i.frequency)) {
    push(`   音调 ${f}Hz 在 4Hz 输出率下折叠到 ${foldFrequency(f, 4)}Hz`);
  }
  push('   1Hz 慢摆与 5Hz 颤动在 4Hz 下完全同相 → 朴素隔点抓取把颤动看成另一次慢摆。');
  push(`   朴素播放器前 4 个输出：${naiveOut.slice(0, 4).map((o) => o.value.toFixed(3)).join(', ')}`);
  const settled = report.outputs.filter((o) => o.trust === 'settled' && o.player === 'slow');
  push(`   经 anti 滤波的 slow 播放器（settled）：${settled.slice(0, 4).map((o) => o.value.toFixed(3)).join(', ')}`);
  push();

  push('2) 编译判定');
  for (const ob of report.compiled.observations) {
    push(`   观察 ${ob.name}（相位 ${ob.phase}）=> ${ob.verdict}`);
    for (const e of ob.explanations) push(`      · ${e}`);
    if (ob.delay) {
      push(`      · 有证延迟：等待窗 ${ob.delay.waitWindowTicks} + 相位 ${ob.delay.phaseSchedulingTicks}` +
        ` = ${ob.delay.certifiedLatencyTicks} 源 tick（${ob.delay.certifiedLatencySeconds.toFixed(3)}s）`);
    }
    if (ob.plans) {
      push(`      · 源端滤波方案状态长度 ${ob.plans.sourceFilterState}；多相方案 ${ob.plans.polyphaseBranchCount} 条分支` +
        `（最深 ${ob.plans.polyphaseBranchDepth}），有界源窗 ${ob.plans.retainedWindow}`);
    }
    push(`      · 复用键：${ob.reuseKey}`);
  }
  push();

  push('3) 暖机与 gap 跨越（gap 覆盖源 tick 2~3）');
  for (const o of report.outputs.filter((o) => o.player === 'slow' || o.player === 'slow:poly')) {
    push(`   tick ${String(o.tick).padStart(2)}  ${o.player.padEnd(10)} trust=${o.trust.padEnd(8)} value=${o.value.toFixed(4)}`);
  }
  push('   多相重组与整带滤波输出逐点相等（见 polyphase 等价测试）。');
  push();

  push('4) 同滤波器、不同相位 → 复用键不同，不能只凭输出频率复用值');
  const keys = report.compiled.observations.map((o) => `      ${o.name}: ${o.reuseKey}`);
  keys.forEach(push);
  push();

  push('5) 告警审计（固定显示时限）');
  if (report.alerts.length) {
    for (const a of report.alerts) {
      push(`   ${a.alert}: fired=${a.fired} rms=${a.rms} 有效频带(${a.effectiveBand.kind})=[${a.effectiveBand.band}]` +
        ` 显示截止 tick ${a.displayDeadlineTick}（${a.displayDeadlineSeconds.toFixed(3)}s）`);
    }
  } else {
    push('   颤动被滤波器压制，窗口内未越阈值 → 无告警（正确：慢摆本身不应触发）。');
  }
  push(`   因信任降级被排除的输出：${report.excludedByTrust.length} 个`);
  push();

  push('6) 源中断交接')
  const h = report.handoff;
  push(`   gap ${JSON.stringify(h.gap.span)} 前导出 ${h.bundle.window.length} 个有界样例（checksum ${h.bundle.checksum}）`);
  push(`   gap 后信任恢复曲线：${h.crossingCurve.map((p) => `t${p.tick}:${p.trust}(${Math.min(p.runLength, h.bundle.tapsLength)}/${h.bundle.tapsLength})`).join(' → ')}`);
  push(`   带交接样例路径的输出：${h.pathAWithBundle.map((o) => `t${o.tick}:${o.trust}`).join(' → ')}`);
  push(`   冷启动路径的输出：    ${h.pathBColdStart.map((o) => `t${o.tick}:${o.trust}`).join(' → ')}`);
  h.conclusionsPending.forEach((c) => push(`   · ${c}`));
  push();
  push('7) records 中 desk shown 事件核对');
  for (const a of report.shownAudit) {
    push(`   tick ${a.shown.tick} 相位 ${a.shown.phase}：期望 ${a.expectedTrust}，实际 ${a.actualTrust}，一致=${a.consistent}`);
  }

  return { text: lines.join('\n'), data: report };
}
