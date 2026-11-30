// 回放引擎：接实际采样时刻与目标呈现，核对某次告警使用的有效频带与有证延迟，
// 并演练源中断后下一段接入点对样例的复用与“缺滤波历史 → 待观察”标记。
import { readFile } from 'node:fs/promises';
import { FilterRegistry } from '../dsp/registry.mjs';
import { compileProgram, VERDICT } from '../dsp/compiler.mjs';
import { parseProgram } from '../lang/parser.mjs';
import { Player, PolyphasePlayer, NaivePlayer } from './player.mjs';
import { AlertMonitor } from './alert.mjs';
import { buildStreamFromRecords, buildEventStream, aliasDemo } from './signal.mjs';
import { tapChecksum } from '../dsp/compiler.mjs';

// 从 records.json 反推出等价 OSL 规程（源/滤波/目标/两个观察）。
export function buildOslFromRecords(records) {
  const f = records.filter;
  const lines = [
    `source arm rate ${records.rates.source} band [0,${records.rates.source / 2 - 1}] phase 0;`,
    `filter ${f.id} taps [${f.taps.join(', ')}] need ${f.need} delay ${f.delay};`,
    `target desk history ${records.targets.desk.history} delay ${records.targets.desk.delay}` +
      ` sourceFilter polyphase;`,
    `observe slow = downsample arm to ${records.rates.slow} phase 0 keep [0,1]` +
      ` filter ${f.id} target desk delay <= ${records.targets.desk.delay};`,
    `observe shift = downsample arm to ${records.rates.slow} phase 1 keep [0,1]` +
      ` filter ${f.id} target desk delay <= ${records.targets.desk.delay};`,
    `alert sway = on slow band [0,1] window 2 threshold 1.2 deadline 2;`,
  ];
  return lines.join('\n');
}

export async function replayRecords(folder = 'fixtures') {
  const records = JSON.parse(await readFile(`${folder}/records.json`, 'utf8'));
  const osl = buildOslFromRecords(records);
  return replayOsl(osl, records);
}

export function replayOsl(oslText, records, options = {}) {
  const ast = parseProgram(oslText);
  const registry = new FilterRegistry();
  if (records?.filter && !ast.filters.some((f) => f.id === records.filter.id)) {
    registry.registerRecord(records.filter);
  }
  const knownTones = records?.inputs?.map((i) => i.frequency) ?? [];
  const compiled = compileProgram(ast, registry, { knownTones });

  const events = records
    ? buildStreamFromRecords(records)
    : buildEventStream({ sourceRate: ast.sources[0].rate, ...(options.stream ?? {}) });

  const players = createPlayers(compiled, registry);
  const monitors = new Map(
    compiled.alerts.map((a) => [a.on, new AlertMonitor(a, compiled.observations.find((o) => o.name === a.on))]),
  );

  const trace = [];
  for (const event of events) {
    for (const player of Object.values(players)) {
      const out = player.push(event);
      if (!out) continue;
      trace.push(out);
      const monitor = monitors.get(player.name);
      if (monitor) monitor.push(out);
    }
  }

  const shownAudit = records ? auditShownEvents(records, trace) : [];
  const handoff = exerciseHandoff(compiled, registry, events);

  return {
    osl: oslText,
    compiled: summarizeCompiled(compiled),
    naiveAlias: aliasDemo(
      records?.rates.source ?? ast.sources[0].rate,
      compiled.observations[0].outputRate,
      knownTones.length ? knownTones : [1, 5],
    ),
    outputs: trace,
    alerts: [...monitors.values()].flatMap((m) => m.firings),
    excludedByTrust: [...monitors.values()].flatMap((m) => m.skipped),
    shownAudit,
    handoff,
  };
}

function createPlayers(compiled, registry) {
  const players = {};
  for (const ob of compiled.observations) {
    const params = {
      name: ob.name,
      sourceRate: ob.sourceRate,
      outputRate: ob.outputRate,
      phase: ob.phase,
      M: ob.decimation,
    };
    if (ob.verdict === VERDICT.SAFE) {
      players[ob.name] = new NaivePlayer(params);
    } else if (ob.verdict === VERDICT.FILTERED) {
      const entry = registry.get(ob.filter.id);
      players[ob.name] = new Player({ ...params, taps: entry.taps, mode: 'filter' });
      players[`${ob.name}:poly`] = new PolyphasePlayer({
        ...params,
        name: `${ob.name}:poly`,
        taps: entry.taps,
        allBranches: ob.plans.polyphase.allBranches,
      });
    } else {
      players[ob.name] = new NaivePlayer({ ...params, name: `${ob.name}(unrepresentable)` });
    }
  }
  return players;
}

// 核对 records 里 desk 两次 shown：相位是否对得上、信任结论是否一致、输入窗是否落在连续段。
function auditShownEvents(records, trace) {
  return records.events.filter((e) => e.kind === 'shown').map((shown) => {
    // shown.tick 是 desk 呈现时刻；按相位找到该观察在同一输出节拍上的实际输出
    const sameBeat = trace.filter((o) =>
      !o.player.includes(':poly') && Math.floor(shown.tick / 3) === Math.floor(o.tick / 3));
    const owner = shown.phase === 0 ? 'slow' : 'shift';
    const match = sameBeat.find((o) => o.player === owner) ?? sameBeat[0];
    const spanTouchesGap = records.events.some((e) =>
      e.kind === 'gap' && e.span[0] <= shown.inputSpan[1] && e.span[1] >= shown.inputSpan[0]);
    const expectedTrust = spanTouchesGap ? 'crossing' : 'settled';
    return {
      shown,
      matchedPlayer: match?.player ?? null,
      matchedTick: match?.tick ?? null,
      expectedTrust,
      actualTrust: match?.trust ?? null,
      consistent: match ? match.trust === expectedTrust : false,
      spanTouchesGap,
    };
  });
}

// 断点交接演练：在 gap 前导出有界样例，下一段分别以 完整交接 / 丢历史冷启动 两种方式接入。
function exerciseHandoff(compiled, registry, events) {
  const ob = compiled.observations.find((o) => o.verdict === VERDICT.FILTERED);
  if (!ob) return null;
  const entry = registry.get(ob.filter.id);
  const gap = events.find((e) => e.kind === 'gap');
  if (!gap) return null;

  const before = events.filter((e) => e.kind === 'sample' && e.tick < gap.span[0]);
  const after = events.filter((e) => e.kind === 'sample' && e.tick > gap.span[1]);

  const donor = new Player({
    name: ob.name, sourceRate: ob.sourceRate, outputRate: ob.outputRate,
    phase: ob.phase, M: ob.decimation, taps: entry.taps, mode: 'filter',
  });
  for (const e of before) donor.push(e);
  const bundle = donor.exportHandoff(gap.span[0]);
  bundle.checksum = tapChecksum(entry.taps);

  // 路径 A：下一段拿到交接样例（有界窗口可复用），但 gap 清空了连续性计数。
  // 等待窗重新填满前输出 crossing；填满后历史样例与新段样本共同构成可信窗。
  const receiverA = Player.fromHandoff(bundle, {
    name: `${ob.name}:handoff`, sourceRate: ob.sourceRate, outputRate: ob.outputRate,
    phase: ob.phase, M: ob.decimation, taps: entry.taps, mode: 'filter',
  });
  receiverA.everGapped = true;
  receiverA.runLength = 0; // gap 打断连续性，计数从 0 重新积累
  const traceA = after.map((e) => receiverA.push(e)).filter(Boolean).map((o) => ({
    tick: o.tick, trust: o.trust, value: round(o.value),
  }));

  // 路径 B：交接样例丢失，冷启动且位于 gap 之后 → crossing（缺滤波历史 + 跨越不连续），
  // 等待窗填满后才 settled；待观察期间保真结论挂起。
  const receiverB = new Player({
    name: `${ob.name}:cold`, sourceRate: ob.sourceRate, outputRate: ob.outputRate,
    phase: ob.phase, M: ob.decimation, taps: entry.taps, mode: 'filter',
  });
  receiverB.everGapped = true;
  const traceB = after.map((e) => receiverB.push(e)).filter(Boolean).map((o) => ({
    tick: o.tick, trust: o.trust, value: round(o.value),
  }));

  // 两条路径在“等待窗重新填满”的临界点：逐样本记录信任态（含非输出 tick），
  // 让调用方能看到 crossing 何时翻成 settled。
  const curve = new Player({
    name: `${ob.name}:curve`, sourceRate: ob.sourceRate, outputRate: ob.outputRate,
    phase: ob.phase, M: ob.decimation, taps: entry.taps, mode: 'filter',
  });
  curve.everGapped = true;
  const crossingCurve = after.slice(0, entry.taps.length + 1).map((e) => {
    curve.push(e);
    return { tick: e.tick, runLength: curve.runLength, trust: curve.classify() };
  });

  return {
    gap,
    bundle,
    reusableSamples: bundle.window,
    pathAWithBundle: traceA,
    pathBColdStart: traceB,
    crossingCurve,
    conclusionsPending: [
      `gap 后等待窗需重新积累 ${entry.taps.length} 个连续样本，之前的输出不得用于告警`,
      '路径 A 复用了交接样例，但连续性计数被 gap 清零，等待窗填满前仍标 crossing；历史只在无 gap 的连续接入时才能直接给 settled',
      '路径 B 缺滤波历史冷启动，同样在等待窗填满前标 crossing（缺历史 + 跨越不连续），保真结论挂起',
    ],
  };
}

function summarizeCompiled(compiled) {
  return {
    observations: compiled.observations.map((o) => ({
      name: o.name,
      verdict: o.verdict,
      decimation: o.decimation,
      phase: o.phase,
      keep: o.keep,
      reuseKey: o.reuseKey ?? null,
      filter: o.filter ? {
        id: o.filter.id,
        evidenceScope: o.filter.evidenceScope,
        checksum: o.filter.checksum,
      } : null,
      delay: o.delay ?? null,
      aliasHits: o.alias.hits,
      reasons: o.reasons,
      explanations: o.explanations,
      target: o.target,
      trustRule: o.trustRule ?? null,
      plans: o.plans ? {
        sourceFilterState: o.plans.sourceFilter?.stateLength ?? null,
        polyphaseBranchCount: o.plans.polyphase?.branchCount ?? null,
        polyphaseBranchDepth: o.plans.polyphase?.branchDepth ?? null,
        polyphaseFormula: o.plans.polyphase?.formula ?? null,
        retainedWindow: o.plans.polyphase?.retainedWindow ?? null,
      } : null,
    })),
    alerts: compiled.alerts,
  };
}

function round(x) {
  return Math.round(x * 1e10) / 1e10;
}
