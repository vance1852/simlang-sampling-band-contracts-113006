// 采样适配编译器。
// 三级编译判定：
//   BAND_LIMITED_SAFE —— 频带本身折叠后不与保真带异区相交，无需滤波即可抽取；
//   FILTER_GUARANTEED —— 存在混叠，但登记/设计的滤波器有证据压制，可给出有证延迟；
//   UNREPRESENTABLE   —— 目标带超出输出奈奎斯特，或滤波在时延/空间预算内无表示。
import { contamination, intersect, aliasImages, foldFrequency } from './bands.mjs';
import { polyphasePartition, frequencyResponse, resolveTaps } from './fir.mjs';
import { certifyFilter } from './registry.mjs';
import { createHash } from 'node:crypto';

export const VERDICT = {
  SAFE: 'BAND_LIMITED_SAFE',
  FILTERED: 'FILTER_GUARANTEED',
  NONE: 'UNREPRESENTABLE',
};

export function compileProgram(ast, registry, options = {}) {
  const knownTones = options.knownTones ?? [];
  const sources = new Map(ast.sources.map((s) => [s.name, s]));
  const targets = new Map(ast.targets.map((t) => [t.id, t]));
  for (const node of ast.filters) {
    // 规程文本里的滤波器给 tone 级证据：对已知音调实测，落在通带/阻带容差内才登记为已验证。
    const source = ast.sources[0];
    const hint = { verifiedTones: [], keepGain: {}, rejectGain: {} };
    if (source && knownTones.length) {
      const tmpTaps = resolveTaps(node.taps ?? []);
      for (const f of knownTones) {
        const g = frequencyResponse(tmpTaps, f, source.rate).gain;
        if (g <= 0.001 + 1e-12) {
          hint.verifiedTones.push(f);
          hint.rejectGain[String(f)] = [0, 0.001];
        } else if (Math.abs(1 - g) <= 0.001 + 1e-9) {
          hint.verifiedTones.push(f);
          hint.keepGain[String(f)] = [0.999, 1.001];
        }
      }
    }
    registry.registerFromAst(node, hint);
  }

  const results = ast.observes.map((ob) => compileObserve(ob, sources, targets, registry, knownTones));
  return {
    program: ast,
    observations: results,
    alerts: ast.alerts.map((a) => compileAlert(a, results)),
  };
}

function compileAlert(alertNode, observations) {
  const owner = observations.find((o) => o.name === alertNode.on);
  const problems = [];
  if (!owner) problems.push(`alert 引用了不存在的观察 ${alertNode.on}`);
  if (owner && owner.verdict === VERDICT.NONE) problems.push(`承载观察 ${owner.name} 不可表示，告警无可靠输入`);
  if (owner && !intersect(alertNode.band, owner.keep)) {
    problems.push(`告警带 [${alertNode.band}] 不在保真带 [${owner.keep}] 内`);
  }
  return {
    ...alertNode,
    feasible: problems.length === 0,
    problems,
    deadlineTicks: Math.round(alertNode.deadline * owner.outputRate),
  };
}

function compileObserve(ob, sources, targets, registry, knownTones) {
  const explanations = [];
  const source = sources.get(ob.source);
  if (!source) throw new Error(`observe ${ob.name} 引用了未声明的源 ${ob.source}`);
  const M = source.rate / ob.outputRate;
  if (!Number.isInteger(M) || M < 1) {
    throw new Error(`observe ${ob.name}：速率比 ${source.rate}/${ob.outputRate} 不是正整数`);
  }
  if (ob.phase < 0 || ob.phase >= M) {
    throw new Error(`observe ${ob.name}：相位 ${ob.phase} 必须落在 [0,${M - 1}]`);
  }
  if (!intersect(ob.keep, source.band) && ob.keep[0] >= source.band[1]) {
    explanations.push(`注意：保真带 [${ob.keep}] 超出源声明频带 [${source.band}]`);
  }

  const target = ob.target ? targets.get(ob.target) : undefined;
  const outNyquist = ob.outputRate / 2;
  const base = {
    name: ob.name,
    source: ob.source,
    sourceRate: source.rate,
    outputRate: ob.outputRate,
    decimation: M,
    phase: ob.phase,
    keep: ob.keep,
    delayBound: ob.delayBound ?? null,
    explanations,
  };

  // 1) 目标带必须能在输出采样率下表示
  if (ob.keep[1] > outNyquist) {
    return {
      ...base,
      verdict: VERDICT.NONE,
      alias: aliasView(source, ob),
      reasons: [`保真带上界 ${ob.keep[1]}Hz 超过输出奈奎斯特 ${outNyquist}Hz，任何 ${ob.outputRate}Hz 采样都无法表示该带`],
      plans: null,
    };
  }

  // 2) 频带折叠分析：源频带完全落在输出基带内时，折叠只有基带像，无混叠
  const alias = aliasView(source, ob);
  const whollyInBaseband = source.band[1] <= outNyquist + 1e-9;
  if (alias.hits.length === 0 || whollyInBaseband) {
    explanations.push(whollyInBaseband
      ? `源频带 [${source.band}] 完全落在输出奈奎斯特 ${outNyquist}Hz 内，折叠后只有基带像，与保真带 [${ob.keep}] 无异区相交`
      : `源频带 [${source.band}] 折叠到 ${ob.outputRate}Hz 后只有基带像，与保真带 [${ob.keep}] 无异区相交`);
    return {
      ...base,
      verdict: VERDICT.SAFE,
      alias,
      filter: null,
      plans: naivePlan(M, ob.phase),
      reasons: [],
      reuseKey: `naive|${ob.source}|M=${M}|p=${ob.phase}`,
    };
  }

  // 3) 需要滤波：选登记滤波器或现场设计低通
  const filterDecision = chooseFilter(ob, source, registry, alias, knownTones);
  if (!filterDecision.ok) {
    return {
      ...base,
      verdict: VERDICT.NONE,
      alias,
      reasons: filterDecision.reasons,
      plans: null,
    };
  }
  const { entry, certification, designNote } = filterDecision;
  explanations.push(...certification.reasons);
  if (designNote) explanations.push(designNote);

  // 4) 时延与空间预算
  const L = entry.taps.length;
  const waitDelay = L - 1;
  const certifiedLatency = waitDelay + ob.phase; // 等待窗 + 输出相位排程，单位源 tick
  const delay = {
    waitWindowTicks: waitDelay,
    phaseSchedulingTicks: ob.phase,
    certifiedLatencyTicks: certifiedLatency,
    certifiedLatencySeconds: certifiedLatency / source.rate,
    groupDelayTicks: entry.groupDelay,
    groupDelaySeconds: entry.groupDelay / source.rate,
  };
  const plans = buildPlans(entry, M, ob.phase, source.rate, ob.outputRate);
  const feasibility = checkTarget(target, L, certifiedLatency, plans, ob);
  if (!feasibility.ok) {
    return {
      ...base,
      verdict: VERDICT.NONE,
      alias,
      filter: { id: entry.id, certification, delay },
      plans,
      reasons: feasibility.reasons,
    };
  }
  if (ob.delayBound !== null && ob.delayBound !== undefined && certifiedLatency > ob.delayBound) {
    return {
      ...base,
      verdict: VERDICT.NONE,
      alias,
      filter: { id: entry.id, certification, delay },
      plans,
      reasons: [`有证延迟 ${certifiedLatency} 源 tick 超过 observe 声明的 delay <= ${ob.delayBound}`],
    };
  }

  return {
    ...base,
    verdict: VERDICT.FILTERED,
    alias,
    filter: {
      id: entry.id,
      checksum: tapChecksum(entry.taps),
      certification,
      evidenceScope: certification.scope,
      verifiedTones: entry.evidence.verified,
      residualZones: certification.scope === 'tone' ? alias.hits : [],
    },
    delay,
    target: feasibility.report,
    plans,
    reasons: [],
    reuseKey: `${entry.id}|${ob.source}|M=${M}|p=${ob.phase}`,
    trustRule: {
      warmup: `连续样本少于 ${L} 个（前 ${waitDelay} 个源 tick）时，输出标 warmup，保真结论待观察`,
      crossing: '任何 gap 之后，等待窗重新被连续样本填满前，输出标 crossing',
      settled: `输出 n 仅在输入窗 [n-${L - 1}, n] 完全落在同一连续段内时可信`,
    },
  };
}

function aliasView(source, ob) {
  const hits = contamination(source.band, ob.keep, ob.outputRate);
  return {
    sourceBand: source.band,
    outputRate: ob.outputRate,
    outputNyquist: ob.outputRate / 2,
    images: aliasImages(source.band, ob.outputRate).map((i) => ({ band: i.band, zones: i.zones })),
    hits: hits.map((h) => ({ band: h.image, zones: h.zones })),
  };
}

function chooseFilter(ob, source, registry, alias, knownTones) {
  // 混叠音调：在输出率下折叠进保真带、且自身不在保真带内的已知源音调。
  const aliasedTones = knownTones
    .map(Number)
    .filter((f) => {
      if (f >= ob.keep[0] && f <= ob.keep[1]) return false;
      const folded = foldFrequency(f, ob.outputRate);
      return folded >= ob.keep[0] && folded <= ob.keep[1];
    });

  if (ob.filter) {
    if (!registry.has(ob.filter)) {
      return { ok: false, reasons: [`observe ${ob.name} 指定的滤波器 ${ob.filter} 未登记`] };
    }
    const entry = registry.get(ob.filter);
    const certification = certifyFilter(entry, {
      sourceRate: source.rate,
      outputRate: ob.outputRate,
      keep: ob.keep,
      aliasedFrequencies: aliasedTones,
    });
    if (!certification.ok) return { ok: false, reasons: certification.reasons };
    return { ok: true, entry, certification };
  }

  // 自动设计：截止取保真带上界，阻带从第一个混叠区开始
  const cutoff = ob.keep[1];
  const stopEdge = ob.outputRate - ob.keep[1];
  const transition = stopEdge - cutoff;
  let lastVerification = null;
  for (let order = 8; order <= 400; order += 2) {
    const id = `auto:lp:${source.rate}:${cutoff}:${order}`;
    const { entry, verification } = registry.designLowpass(id, source.rate, cutoff, order, stopEdge);
    lastVerification = verification;
    if (!verification.passOk || !verification.stopOk) continue;
    const latency = entry.taps.length - 1 + ob.phase;
    if (ob.delayBound !== null && ob.delayBound !== undefined && latency > ob.delayBound) {
      return {
        ok: false,
        reasons: [
          `满足过渡带 ${transition.toFixed(2)}Hz 的最短滤波器仍需 ${entry.taps.length} 抽头，有证延迟 ${latency} > delay 预算 ${ob.delayBound}`,
        ],
      };
    }
    return {
      ok: true,
      entry,
      certification: { ok: true, scope: 'band', reasons: [`自动设计 ${entry.taps.length} 抽头 Hamming 窗 sinc 低通，截止 ${cutoff}Hz、阻带边 ${stopEdge}Hz`] },
      designNote: `按 Kaiser-Hamming 经验阶数随过渡带 ${transition.toFixed(2)}Hz 增长；实测通带波纹 ${verification.passRipple}、阻带峰值 ${verification.maxStopGain}`,
    };
  }
  return { ok: false, reasons: ['阶数搜索到上限仍未满足阻带衰减要求', String(lastVerification?.maxStopGain)] };
}

function naivePlan(M, phase) {
  return {
    sourceFilter: null,
    polyphase: null,
    naive: {
      description: `无滤波，按相位 ${phase} 每 ${M} 个源样本直接取一个`,
      certifiedAliasFreeBand: null,
    },
  };
}

function buildPlans(entry, M, phase, fs, fsOut) {
  const L = entry.taps.length;
  const branches = polyphasePartition(entry.taps, M);
  const maxBranchDepth = Math.max(...branches.map((b) => b.length));
  return {
    sourceFilter: {
      description: '快速源端整带 FIR 滤波后只交低频值；源端保留 L 长度环形状态',
      taps: entry.taps,
      stateLength: L,
      output: `每 ${M} 个源 tick 输出 1 个，取相位 ${phase}`,
    },
    polyphase: {
      description: '源端只保留有界原始样本窗，接端按等价分相重组',
      allBranches: branches,
      branchCount: M,
      branchDepth: maxBranchDepth,
      retainedWindow: L,
      ringCapacity: L,
      formula:
        `y[n'] = Σ_{r=0..${M - 1}} Σ_j h[r+j${M}]·window[r+j${M}]，` +
        `分支 e_r[j]=h[r+j${M}]，作用在源窗内步长 ${M} 的子序列`,
      equivalence: '多相恒等式保证与源端整带滤波+抽取逐点相等（测试数值核对）',
    },
  };
}

function checkTarget(target, L, latency, plans, ob) {
  if (!target) return { ok: true, report: null };
  const reasons = [];
  const report = {
    id: target.id,
    history: target.history,
    requiredHistory: L,
    branchDepth: plans.polyphase.branchDepth,
    delayBudget: target.delay,
    requiredDelay: latency,
  };
  if (target.polyphase && target.history < L) {
    reasons.push(`目标 ${target.id} 历史容量 ${target.history} < 有界源窗需求 ${L}，多相重组无表示`);
  }
  if (target.delay !== undefined && target.delay !== null && latency > target.delay) {
    reasons.push(`目标 ${target.id} 时延预算 ${target.delay} < 有证延迟 ${latency} 源 tick`);
  }
  if (!target.sourceFilter && !target.polyphase) {
    reasons.push(`目标 ${target.id} 既不接受源端滤波也不接受多相重组，没有可落地的方案`);
  }
  return { ok: reasons.length === 0, reasons, report };
}

export function tapChecksum(taps) {
  return createHash('sha256').update(JSON.stringify(taps.map((t) => Number(t.toFixed(15))))).digest('hex').slice(0, 16);
}

// 供回放/测试直接测量某个滤波器在给定频率上的增益。
export function measuredGain(entry, f, fs) {
  return frequencyResponse(entry.taps, f, fs).gain;
}
