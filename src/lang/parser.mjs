// OSL 递归下降语法分析。
// 顶层语句：source / filter / target / observe / alert，均以 ';' 结束。
// 旧 fixtures/program.txt 的三行 source/observe 语法保持兼容。
import { tokenize, ParseError } from './lexer.mjs';

export function parseProgram(text) {
  const p = new Parser(tokenize(text));
  const ast = { sources: [], filters: [], targets: [], observes: [], alerts: [] };
  while (!p.at('eof')) {
    const head = p.peek();
    if (head.type !== 'ident') throw p.fail(`语句应以声明关键字开头，遇到 ${head.value}`);
    switch (head.value) {
      case 'source':
        ast.sources.push(p.parseSource());
        break;
      case 'filter':
        ast.filters.push(p.parseFilter());
        break;
      case 'target':
        ast.targets.push(p.parseTarget());
        break;
      case 'observe':
        ast.observes.push(p.parseObserve());
        break;
      case 'alert':
        ast.alerts.push(p.parseAlert());
        break;
      default:
        throw p.fail(`未知声明 ${head.value}`);
    }
  }
  return ast;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.i + offset, this.tokens.length - 1)];
  }

  at(value) {
    return this.peek().value === value || this.peek().type === value;
  }

  next() {
    return this.tokens[this.i++];
  }

  fail(message) {
    return new ParseError(message, this.peek().pos);
  }

  expect(value) {
    const t = this.next();
    if (t.value !== value) throw new ParseError(`期望 ${value}，遇到 ${t.value || t.type}`, t.pos);
    return t;
  }

  expectIdent() {
    const t = this.next();
    if (t.type !== 'ident') throw new ParseError(`期望标识符，遇到 ${t.value}`, t.pos);
    return t.value;
  }

  expectNum() {
    const t = this.next();
    if (t.type !== 'num') throw new ParseError(`期望数字，遇到 ${t.value}`, t.pos);
    return Number(t.value);
  }

  expectBand() {
    this.expect('[');
    const low = this.expectNum();
    this.expect(',');
    const high = this.expectNum();
    this.expect(']');
    if (low < 0 || high <= low) throw this.fail(`非法频带 [${low},${high}]：要求 0 <= low < high`);
    return [low, high];
  }

  // 读取到 ';' 之前的全部裸记号，供各声明按关键字认领子句。
  clauses() {
    const items = [];
    while (!this.at(';') && !this.at('eof')) items.push(this.next());
    this.expect(';');
    return items;
  }

  takeIdent(items, kw, pos) {
    const idx = items.findIndex((t) => t.type === 'ident' && t.value === kw);
    if (idx < 0) return undefined;
    const val = items[idx + 1];
    if (!val || val.type !== 'ident') throw new ParseError(`${kw} 后需要标识符`, pos);
    items.splice(idx, 2);
    return val.value;
  }

  takeNum(items, kw, pos) {
    const idx = items.findIndex((t) => t.type === 'ident' && t.value === kw);
    if (idx < 0) return undefined;
    let offset = 1;
    if (items[idx + 1]?.type === 'symbol') {
      if (items[idx + 1].value !== '<=') throw new ParseError(`${kw} 后只允许 <= 比较`, pos);
      offset = 2;
    }
    const val = items[idx + offset];
    if (!val || val.type !== 'num') throw new ParseError(`${kw} 后需要数字`, pos);
    items.splice(idx, offset + 1);
    return Number(val.value);
  }

  takeBand(items, kw, pos) {
    const idx = items.findIndex((t) => t.type === 'ident' && t.value === kw);
    if (idx < 0) return undefined;
    const want = items.slice(idx, idx + 6).map((t) => t.value);
    if (want[1] !== '[' || want[3] !== ',' || want[5] !== ']') {
      throw new ParseError(`${kw} 后需要 [low,high] 频带`, pos);
    }
    const low = Number(items[idx + 2].value);
    const high = Number(items[idx + 4].value);
    if (low < 0 || high <= low) throw new ParseError(`非法频带 [${low},${high}]`, pos);
    items.splice(idx, 6);
    return [low, high];
  }

  takeFlag(items, kw) {
    const idx = items.findIndex((t) => t.type === 'ident' && t.value === kw);
    if (idx < 0) return false;
    items.splice(idx, 1);
    return true;
  }

  parseSource() {
    const head = this.next();
    const name = this.expectIdent();
    const items = this.clauses();
    const rate = this.takeNum(items, 'rate', head.pos);
    const band = this.takeBand(items, 'band', head.pos);
    const phase = this.takeNum(items, 'phase', head.pos) ?? 0;
    if (rate === undefined) throw this.fail('source 缺少 rate 子句');
    if (band === undefined) throw this.fail('source 缺少 band 子句');
    this.assertEmpty(items, 'source');
    return { kind: 'source', name, rate, band, phase };
  }

  parseFilter() {
    const head = this.next();
    const id = this.expectIdent();
    const items = this.clauses();
    const taps = this.parseTapsClause(items, head.pos);
    const need = this.takeNum(items, 'need', head.pos);
    const delay = this.takeNum(items, 'delay', head.pos);
    const order = this.takeNum(items, 'order', head.pos);
    const cutoff = this.takeNum(items, 'cutoff', head.pos);
    this.assertEmpty(items, 'filter');
    return { kind: 'filter', id, taps, need, delay, order, cutoff };
  }

  // taps [expr, ...]；表达式记号在括号深度内收集。
  parseTapsClause(items, pos) {
    const idx = items.findIndex((t) => t.type === 'ident' && t.value === 'taps');
    if (idx < 0) return undefined;
    const after = items[idx + 1];
    if (!after || after.value !== '[') throw new ParseError('taps 后需要 [表达式列表]', pos);
    let depth = 0;
    let k = idx + 1;
    for (; k < items.length; k++) {
      if (items[k].value === '[') depth++;
      if (items[k].value === ']') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) throw new ParseError('taps 列表缺少 ]', pos);
    const inner = items.slice(idx + 2, k);
    const exprs = [];
    let cur = [];
    for (const t of inner) {
      if (t.value === ',' && cur.length) {
        exprs.push(cur);
        cur = [];
      } else if (t.value !== ',') {
        cur.push(t);
      }
    }
    if (cur.length) exprs.push(cur);
    if (!exprs.length) throw new ParseError('taps 为空', pos);
    items.splice(idx, k - idx + 1);
    return exprs.map((toks) => toks.map((t) => t.value).join(' '));
  }

  parseTarget() {
    const head = this.next();
    const id = this.expectIdent();
    const items = this.clauses();
    const history = this.takeNum(items, 'history', head.pos);
    const delay = this.takeNum(items, 'delay', head.pos);
    const sourceFilter = this.takeFlag(items, 'sourceFilter');
    const polyphase = this.takeFlag(items, 'polyphase');
    this.assertEmpty(items, 'target');
    return { kind: 'target', id, history, delay, sourceFilter, polyphase };
  }

  parseObserve() {
    const head = this.next();
    const name = this.expectIdent();
    this.expect('=');
    const items = this.clauses();
    // “downsample arm to 4”：downsample 标记后的第一个标识符即源名。
    let sourceName;
    const ds = items.findIndex((t) => t.type === 'ident' && t.value === 'downsample');
    if (ds >= 0) {
      if (items[ds + 1]?.type !== 'ident') throw this.fail('downsample 后需要源名');
      sourceName = items[ds + 1].value;
      items.splice(ds, 2);
    } else {
      sourceName = this.takeIdent(items, 'source', head.pos);
    }
    const to = this.takeNum(items, 'to', head.pos);
    const keep = this.takeBand(items, 'keep', head.pos);
    const phase = this.takeNum(items, 'phase', head.pos) ?? 0;
    const filter = this.takeIdent(items, 'filter', head.pos);
    const target = this.takeIdent(items, 'target', head.pos);
    const delayBound = this.takeNum(items, 'delay', head.pos);
    const deadline = this.takeNum(items, 'deadline', head.pos);
    this.assertEmpty(items, 'observe');
    if (!sourceName) throw this.fail('observe 缺少源名');
    if (to === undefined) throw this.fail('observe 缺少 to 输出速率');
    if (keep === undefined) throw this.fail('observe 缺少 keep 保真目标带');
    return {
      kind: 'observe', name, source: sourceName, outputRate: to, keep,
      phase, filter, target, delayBound, deadline,
    };
  }

  parseAlert() {
    const head = this.next();
    const name = this.expectIdent();
    this.expect('=');
    const items = this.clauses();
    const on = this.takeIdent(items, 'on', head.pos);
    const band = this.takeBand(items, 'band', head.pos);
    const window = this.takeNum(items, 'window', head.pos);
    const threshold = this.takeNum(items, 'threshold', head.pos);
    const deadline = this.takeNum(items, 'deadline', head.pos);
    this.assertEmpty(items, 'alert');
    if (!on) throw this.fail('alert 缺少 on 观察名');
    if (band === undefined) throw this.fail('alert 缺少 band');
    if (window === undefined || threshold === undefined || deadline === undefined) {
      throw this.fail('alert 缺少 window / threshold / deadline 子句');
    }
    return { kind: 'alert', name, on, band, window, threshold, deadline };
  }

  assertEmpty(items, decl) {
    if (items.length) {
      throw this.fail(`${decl} 含无法识别的子句：${items.map((t) => t.value).join(' ')}`);
    }
  }
}
