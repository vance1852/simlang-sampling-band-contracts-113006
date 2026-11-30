// 滤波器登记处：统一管理规程声明的滤波器与运行时设计的低通。
// 两种证据：
//   tone  —— 仅在登记的离散频率上验证（fixtures 的 anti 即此类）；
//   band  —— 全频带扫描验证（designLowpass 生成的滤波器具备）。
import { resolveTaps, linearPhase, groupDelay, designLowpass, verifyBandSpec, frequencyResponse } from './fir.mjs';

export class FilterRegistry {
  constructor() {
    this.byId = new Map();
  }

  registerFromAst(node, hint = {}) {
    const taps = node.taps ? resolveTaps(node.taps) : null;
    const verified = hint.verifiedTones ?? [];
    const entry = {
      id: node.id,
      taps,
      need: node.need ?? (taps ? taps.length : undefined),
      waitDelay: node.delay ?? (taps ? taps.length - 1 : undefined),
      groupDelay: taps ? groupDelay(taps) : null,
      linear: taps ? linearPhase(taps).linear : false,
      evidence: {
        kind: 'tone',
        verified,
        keepGain: hint.keepGain ?? {},
        rejectGain: hint.rejectGain ?? {},
      },
      designed: null,
    };
    this.byId.set(node.id, entry);
    return entry;
  }

  // 从 records.json 风格的登记信息载入（保留其 tone 级证据与容差）。
  registerRecord(rec) {
    const taps = resolveTaps(rec.taps);
    const entry = {
      id: rec.id,
      taps,
      need: rec.need ?? taps.length,
      waitDelay: rec.delay ?? taps.length - 1,
      groupDelay: groupDelay(taps),
      linear: linearPhase(taps).linear,
      evidence: {
        kind: 'tone',
        verified: rec.verifiedDiscreteTones ?? [],
        keepGain: rec.keepGain ?? {},
        rejectGain: rec.rejectGain ?? {},
      },
      designed: null,
    };
    this.byId.set(rec.id, entry);
    return entry;
  }

  // 按抗混叠需求设计并全带验证一个低通，返回 band 级证据。
  designLowpass(id, fs, cutoff, order, stopEdge) {
    const edge = stopEdge ?? Math.max(cutoff * 1.5, fs / 2 * 0.9);
    const taps = designLowpass(fs, cutoff, order, edge);
    const verification = verifyBandSpec(taps, fs, [0, cutoff], edge);
    const entry = {
      id,
      taps,
      need: taps.length,
      waitDelay: taps.length - 1,
      groupDelay: groupDelay(taps),
      linear: true,
      evidence: {
        kind: 'band',
        cutoff,
        stopEdge: edge,
        passRipple: verification.passRipple,
        maxStopGain: verification.maxStopGain,
        passOk: verification.passOk,
        stopOk: verification.stopOk,
      },
      designed: { fs, cutoff, order: taps.length - 1, stopEdge: edge },
    };
    this.byId.set(id, entry);
    return { entry, verification };
  }

  get(id) {
    const entry = this.byId.get(id);
    if (!entry) throw new Error(`未登记的滤波器 ${id}`);
    return entry;
  }

  has(id) {
    return this.byId.has(id);
  }
}

// 判定滤波器对“保真带 / 混叠区”的保证力度。
export function certifyFilter(entry, { sourceRate, outputRate, keep, aliasedFrequencies }) {
  const reasons = [];
  if (!entry.linear) {
    return { ok: false, scope: 'none', reasons: ['滤波器非线性相位，无法给出有证群延迟'] };
  }
  if (entry.evidence.kind === 'band') {
    const ev = entry.evidence;
    if (!ev.passOk || !ev.stopOk) {
      return { ok: false, scope: 'none', reasons: ['全带验证未达到通带/阻带容差'] };
    }
    reasons.push(`全带验证：通带波纹 ≤ ${ev.passRipple}，阻带最大增益 ${ev.maxStopGain}`);
    return { ok: true, scope: 'band', reasons };
  }
  // tone 级证据：逐点核对登记容差，并实测一次
  const ev = entry.evidence;
  for (const f of ev.verified) {
    const g = frequencyResponse(entry.taps, f, sourceRate).gain;
    const keepRange = ev.keepGain[String(f)];
    const rejectRange = ev.rejectGain[String(f)];
    if (keepRange && (g < keepRange[0] || g > keepRange[1])) {
      return { ok: false, scope: 'none', reasons: [`频率 ${f}Hz 通带增益 ${g} 超出 ${keepRange}`] };
    }
    if (rejectRange && (g < rejectRange[0] || g > rejectRange[1])) {
      return { ok: false, scope: 'none', reasons: [`频率 ${f}Hz 阻带增益 ${g} 超出 ${rejectRange}`] };
    }
  }
  const verifiedSet = new Set(ev.verified);
  const unverified = aliasedFrequencies.filter((f) => !verifiedSet.has(f));
  if (unverified.length) {
    reasons.push(`滤波器只在离散频率 [${ev.verified.join(', ')}]Hz 上验证；混叠频率 ${unverified.join(', ')}Hz 无证据，保证仅限已验证音调`);
    return { ok: true, scope: 'tone', reasons, unverified };
  }
  reasons.push(`全部混叠音调 [${aliasedFrequencies.join(', ')}]Hz 均有离散频率证据`);
  return { ok: true, scope: 'tone', reasons };
}
