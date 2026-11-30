// FIR 测量、设计与多相拆分。
// taps 约定：索引 0 对应当前样本，索引 L-1 对应最早样本（交换约定）。
import { evalExpression } from './expr.mjs';

// 在频率 f（Hz，采样率 fs）处求 H(f) = Σ h[k] e^{-j2π f k/fs}。
export function frequencyResponse(taps, f, fs) {
  let re = 0;
  let im = 0;
  for (let k = 0; k < taps.length; k++) {
    const theta = -2 * Math.PI * f * k / fs;
    re += taps[k] * Math.cos(theta);
    im += taps[k] * Math.sin(theta);
  }
  return { re, im, gain: Math.hypot(re, im), phase: Math.atan2(im, re) };
}

export function measureGains(taps, frequencies, fs) {
  return Object.fromEntries(
    frequencies.map((f) => [String(f), frequencyResponse(taps, f, fs).gain]),
  );
}

// 线性相位（对称/反对称）检测；对称 FIR 的群延迟恒为 (L-1)/2 个源 tick。
export function linearPhase(taps) {
  const L = taps.length;
  let symmetric = true;
  let antisymmetric = true;
  for (let k = 0; k < L; k++) {
    if (Math.abs(taps[k] - taps[L - 1 - k]) > 1e-12) symmetric = false;
    if (Math.abs(taps[k] + taps[L - 1 - k]) > 1e-12) antisymmetric = false;
  }
  return { symmetric, antisymmetric, linear: symmetric || antisymmetric };
}

export function groupDelay(taps) {
  if (!linearPhase(taps).linear) return null;
  return (taps.length - 1) / 2;
}

// 窗口 sinc 低通（Hamming 窗）。order 为偶数时取 order+1 抽头，保证整数群延迟。
// passEdge 为通带边缘、stopEdge 为阻带边缘；sinc 的 -6dB 截止取二者中点，
// 使通带边增益≈1、阻带边获得窗型的满衰减。
export function designLowpass(fs, passEdge, order, stopEdge = null) {
  const n = order % 2 === 0 ? order + 1 : order;
  const mid = (n - 1) / 2;
  const cutoff = stopEdge === null ? passEdge : (passEdge + stopEdge) / 2;
  const wc = 2 * Math.PI * cutoff / fs;
  const taps = [];
  for (let i = 0; i < n; i++) {
    const k = i - mid;
    const sinc = k === 0 ? wc / Math.PI : Math.sin(wc * k) / (Math.PI * k);
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1));
    taps.push(sinc * window);
  }
  return normalizeUnity(taps);
}

// 调整系数使直流增益恰为 1（保持线性相位）。
export function normalizeUnity(taps) {
  const sum = taps.reduce((a, b) => a + b, 0);
  return taps.map((h) => h / sum);
}

// 全带实测：在 [0,fs/2] 上扫描，判定通带波纹与阻带衰减是否达标。
// 过渡带 (passband[1], stopEdge) 不参与判定——那里本就允许增益从 1 滚降到 0。
export function verifyBandSpec(taps, fs, passband, stopEdge, passRipple = 0.02, stopGain = 0.001) {
  const points = Math.max(4096, taps.length * 16);
  const passGains = [];
  const stopGains = [];
  let maxPass = 0;
  let minPass = Infinity;
  for (let i = 0; i <= points; i++) {
    const f = (fs / 2) * (i / points);
    const g = frequencyResponse(taps, f, fs).gain;
    if (f <= passband[1]) {
      passGains.push([f, g]);
      maxPass = Math.max(maxPass, g);
      minPass = Math.min(minPass, g);
    } else if (f >= stopEdge) {
      stopGains.push([f, g]);
    }
  }
  const worstStop = Math.max(...stopGains.map(([, g]) => g));
  return {
    passRipple: round(Math.max(Math.abs(1 - maxPass), Math.abs(1 - minPass))),
    maxStopGain: round(worstStop),
    passOk: maxPass <= 1 + passRipple && minPass >= 1 - passRipple,
    stopOk: worstStop <= stopGain,
    passGains,
    stopGains,
  };
}

// 抽取比 M 下的多相拆分。
// 整带卷积 y[n]=Σ_{k=0}^{L-1} h[k] x[n-k]，输出网格 n=Mn'+p 时令 k=jM+p：
//   y[n'] = Σ_j h[jM+p] x[Mn' - jM] = Σ_j e_p[j] x[M(n'-j)]。
// 接端分支窗口 window[j]=x[M(n'-j)]（j=0 最新），因此返回的分支系数按 j 升序，
// 即 e_p[j]=h[p+jM]，与窗口同序，可直接点积。
export function polyphasePartition(taps, M) {
  const branches = Array.from({ length: M }, () => []);
  for (let r = 0; r < M; r++) {
    for (let k = r; k < taps.length; k += M) branches[r].push(taps[k]);
  }
  return branches;
}

export function branchForPhase(M, phase) {
  return ((phase % M) + M) % M;
}

// 把登记的 taps 文本表达式求值为数值系数。
export function resolveTaps(rawTaps) {
  if (rawTaps === undefined) return undefined;
  if (rawTaps.every((t) => typeof t === 'number')) return rawTaps;
  return rawTaps.map((expr) => evalExpression(expr));
}

function round(x) {
  return Math.round(x * 1e12) / 1e12;
}
