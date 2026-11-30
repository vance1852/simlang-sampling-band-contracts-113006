// 本地回放播放器。
// 三种受控观察播放器共用同一信任状态机：
//   warmup   —— 暖机：滤波器等待窗尚未被连续真实样本填满，结论待观察；
//   crossing —— 跨越不连续窗口：gap 之后、等待窗重新填满之前，窗口内含缺口；
//   settled  —— 窗内全部为同一连续段的真实样本，输出按认证范围可信。
// 朴素播放器仅用于演示混叠，不产出任何保真结论。

export class Player {
  constructor({ name, sourceRate, outputRate, phase, M, taps = null, mode = 'filter', initialState = null }) {
    this.name = name;
    this.sourceRate = sourceRate;
    this.outputRate = outputRate;
    this.M = M;
    this.phase = phase;
    this.taps = taps;
    this.mode = mode; // 'naive' | 'filter' | 'polyphase'
    this.L = taps ? taps.length : 0;
    this.window = initialState?.window
      ? [...initialState.window]
      : new Array(this.L).fill(0); // 同序：索引 0 当前，L-1 最早；初态零填充
    this.runLength = initialState?.runLength ?? 0; // 自上次 gap 起的连续真实样本数
    this.tickCount = 0;
    this.outputs = [];
    this.resumedFrom = initialState?.resumedFrom ?? null;
    this.everGapped = false;
  }

  // event: { kind: 'sample', tick, epoch, value } 或 { kind: 'gap', span:[a,b], epoch }
  push(event) {
    if (event.kind === 'gap') {
      this.runLength = 0;
      this.everGapped = true;
      return null;
    }
    this.tickCount++;
    this.runLength++;
    if (this.taps) {
      // window 按交换约定维护：window[0] 为当前样本，window[L-1] 为最早样本。
      this.window = [event.value, ...this.window].slice(0, this.L);
    }
    // 输出网格：源 tick n 满足 n mod M = phase
    if (event.tick % this.M !== this.phase) return null;

    const trust = this.classify();
    const value = this.compute(event);
    const out = {
      player: this.name,
      tick: event.tick,
      epoch: event.epoch,
      timeSeconds: event.tick / this.sourceRate,
      value,
      trust,
      mode: this.mode,
      window: this.taps
        ? { startTick: event.tick - (this.L - 1), endTick: event.tick, length: this.L }
        : { startTick: event.tick, endTick: event.tick, length: 1 },
      reasons: trustReasons(trust, this.L, this.runLength, this.resumedFrom),
    };
    this.outputs.push(out);
    return out;
  }

  classify() {
    if (!this.taps) return 'settled'; // 朴素播放器：无滤波历史概念，但也无认证
    if (this.runLength >= this.L) return 'settled';
    // 等待窗未填满：冷启动缺历史叫 warmup；gap 之后重新积累叫 crossing
    return this.everGapped || this.resumedFrom !== null ? 'crossing' : 'warmup';
  }

  compute(event) {
    if (!this.taps) return event.value; // 朴素：直接抓点
    // taps 与 window 同序（索引 0 当前样本），点积即 FIR 输出。
    let acc = 0;
    for (let k = 0; k < this.L; k++) acc += this.taps[k] * this.window[k];
    return acc;
  }

  // 源中断后交给下一段接入点的可复用样例（有界）。
  exportHandoff(atTick) {
    return {
      player: this.name,
      mode: this.mode,
      atTick,
      window: [...this.window],
      runLength: this.runLength,
      tapsLength: this.L,
      note: this.runLength < this.L
        ? '滤波历史不完整：接入方恢复后，等待窗填满前的输出必须标 warmup/crossing'
        : '滤波历史完整：接入方恢复后可直接产出 settled 输出（仍需核对下一段无 gap）',
    };
  }

  static fromHandoff(handoff, params) {
    return new Player({
      ...params,
      initialState: {
        window: handoff.window ?? handoff.ring,
        runLength: handoff.runLength,
        resumedFrom: handoff.atTick,
      },
    });
  }
}

function trustReasons(trust, L, runLength, resumedFrom) {
  if (trust === 'settled') {
    return [`等待窗 ${L} 个样本全部来自同一连续段，输出在滤波器认证范围内可信`];
  }
  if (trust === 'warmup') {
    return [
      `暖机缺历史：滤波器需 ${L} 个连续样本，当前仅 ${runLength} 个；`,
      '本输出含零填充初态，保真结论待观察，不计入告警',
    ];
  }
  return [
    `跨越不连续窗口：自 ${resumedFrom ?? 'gap'} 恢复后仅累积 ${runLength}/${L} 个连续样本；`,
    '等待窗跨越 gap，输出暂不可信，待窗内全部为新段样本后恢复 settled',
  ];
}

// 多相播放器：源端预先保留有界原始样本窗（L 长，与滤波器等待窗同尺寸），
// 接端按等价分相重组，与“快速源端整带滤波后按相位 p 抽取”逐点相等。
//
// 恒等式（输出网格 n=Mn'+p，window[k]=x[n-k]）：
//   y[n'] = Σ_{k=0}^{L-1} h[k]·window[k]
//         = Σ_{r=0}^{M-1} Σ_j h[r+jM]·window[r+jM]
// 每个 r 是一条多相分支：系数 e_r[j]=h[r+jM]，作用在源窗内步长为 M 的子序列上。
// 接端做的是有界重组（源窗大小固定为 L），不引入额外延迟或状态。
export class PolyphasePlayer extends Player {
  constructor(params) {
    super({ ...params, mode: 'polyphase' });
    this.allBranches = params.allBranches; // branches[r] = [h[r], h[r+M], ...]
  }

  compute() {
    let acc = 0;
    for (let r = 0; r < this.M; r++) {
      const e = this.allBranches[r];
      for (let j = 0; j < e.length; j++) {
        const k = r + j * this.M;
        acc += e[j] * this.window[k];
      }
    }
    return acc;
  }

  exportHandoff(atTick) {
    const bundle = super.exportHandoff(atTick);
    bundle.branchCount = this.M;
    return bundle;
  }
}

export class NaivePlayer extends Player {
  constructor(params) {
    super({ ...params, taps: null, mode: 'naive' });
  }
}
