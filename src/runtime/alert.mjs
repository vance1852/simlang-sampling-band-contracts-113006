// 告警监测：在慢播放器的输出序列上按固定窗口求值，要求在固定时间内显示。
// 暖机/跨越输出不得参与告警；告警触发时回带有效频带与有证延迟证据。

export class AlertMonitor {
  constructor(spec, observation) {
    this.spec = spec; // 编译后的 alert 节点
    this.observation = observation; // 编译后的 observe 结果
    this.buffer = []; // 仅含 settled 输出
    this.firings = [];
    this.skipped = []; // 因信任降级被排除的输出
  }

  push(output) {
    if (output.trust !== 'settled') {
      this.skipped.push({ tick: output.tick, trust: output.trust });
      return null;
    }
    this.buffer.push(output);
    if (this.buffer.length > this.spec.window) this.buffer.shift();
    if (this.buffer.length < this.spec.window) return null;

    const rms = Math.sqrt(this.buffer.reduce((a, o) => a + o.value ** 2, 0) / this.buffer.length);
    const fired = rms >= this.spec.threshold;
    const lastTick = this.buffer[this.buffer.length - 1].tick;
    const firing = {
      alert: this.spec.name,
      fired,
      rms: round(rms),
      threshold: this.spec.threshold,
      window: this.spec.window,
      atSourceTick: lastTick,
      displayDeadlineTick: lastTick + this.spec.deadlineTicks,
      displayDeadlineSeconds: (lastTick + this.spec.deadlineTicks) / this.observation.sourceRate,
      effectiveBand: effectiveBand(this.observation),
      certifiedDelay: this.observation.delay,
      evidenceScope: this.observation.filter?.evidenceScope ?? null,
      trust: 'settled',
    };
    if (fired) this.firings.push(firing);
    return firing;
  }
}

// 某次告警使用的有效频带：
//  band 级证据 → 整条保真带；tone 级证据 → 仅已验证音调，其余显式列为未覆盖。
export function effectiveBand(observation) {
  if (observation.verdict === 'BAND_LIMITED_SAFE') {
    return {
      kind: 'band',
      band: observation.keep,
      note: '频带折叠无混叠，整条保真带有效',
      uncovered: [],
    };
  }
  if (observation.filter?.evidenceScope === 'band') {
    return {
      kind: 'band',
      band: observation.keep,
      note: '滤波器全带验证通过，整条保真带有效',
      uncovered: [],
    };
  }
  const verified = observation.filter?.verifiedTones ?? observation.verifiedTones ?? [];
  return {
    kind: 'tone',
    band: observation.keep,
    verifiedTones: verified,
    note: '滤波器仅在离散频率上验证，有效频带仅限这些音调',
    uncovered: observation.filter?.residualZones ?? [],
  };
}

function round(x) {
  return Math.round(x * 1e10) / 1e10;
}
