// 安全算术表达式：只支持数字、+ - * /、括号、sqrt/abs 与常量 PI。
// 用于求值 filter 登记的 taps 文本（如 1/(2*sqrt(3))），不使用 eval。
import { tokenize, ParseError } from '../lang/lexer.mjs';

const FUNCS = { sqrt: Math.sqrt, abs: Math.abs };
const CONSTS = { PI: Math.PI };

export function evalExpression(text) {
  const tokens = tokenize(text).filter((t) => t.type !== 'eof');
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];

  function parseExpr() {
    let v = parseTerm();
    while (peek()?.value === '+' || peek()?.value === '-') {
      const op = next().value;
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseTerm() {
    let v = parseFactor();
    while (peek()?.value === '*' || peek()?.value === '/') {
      const op = next().value;
      const r = parseFactor();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function parseFactor() {
    // 一元负号
    if (peek()?.value === '-') {
      next();
      return -parseFactor();
    }
    const t = next();
    if (t === undefined) throw new ParseError('表达式意外结束');
    if (t.type === 'num') return Number(t.value);
    if (t.type === 'ident') {
      if (Object.hasOwn(CONSTS, t.value)) return CONSTS[t.value];
      if (Object.hasOwn(FUNCS, t.value)) {
        if (next()?.value !== '(') throw new ParseError(`${t.value} 后缺少 (`, t.pos);
        const arg = parseExpr();
        if (next()?.value !== ')') throw new ParseError(`缺少 )`, t.pos);
        return FUNCS[t.value](arg);
      }
      throw new ParseError(`表达式中不允许的标识符 ${t.value}`, t.pos);
    }
    if (t.value === '(') {
      const v = parseExpr();
      if (next()?.value !== ')') throw new ParseError('缺少 )', t.pos);
      return v;
    }
    throw new ParseError(`意外记号 ${t.value}`, t.pos);
  }

  const value = parseExpr();
  if (i !== tokens.length) throw new ParseError(`表达式尾部多余记号 ${peek()?.value}`);
  return value;
}
