// OSL 词法分析：把规程文本切成记号。
// 记号类型：num / ident / symbol；# 到行尾为注释；换行不做分隔，语句以 ';' 结束。
const TWO_CHAR = new Set(['<=']);
const SYMBOLS = new Set(['[', ']', ',', '(', ')', ';', '=', '+', '-', '*', '/', '<']);

export function tokenize(text) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const bump = (n) => {
    for (let k = 0; k < n; k++) {
      if (text[i + k] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
    i += n;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '#') {
      while (i < text.length && text[i] !== '\n') bump(1);
      continue;
    }
    if (/\s/.test(c)) {
      bump(1);
      continue;
    }
    const pos = { line, col };
    if (/\d/.test(c)) {
      let j = i;
      while (j < text.length && /[0-9.]/.test(text[j])) j++;
      const raw = text.slice(i, j);
      if (!/^\d+(\.\d+)?$/.test(raw)) throw new ParseError(`非法数字 ${raw}`, pos);
      tokens.push({ type: 'num', value: raw, pos });
      bump(j - i);
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      tokens.push({ type: 'ident', value: text.slice(i, j), pos });
      bump(j - i);
      continue;
    }
    const two = text.slice(i, i + 2);
    if (TWO_CHAR.has(two)) {
      tokens.push({ type: 'symbol', value: two, pos });
      bump(2);
      continue;
    }
    if (SYMBOLS.has(c)) {
      tokens.push({ type: 'symbol', value: c, pos });
      bump(1);
      continue;
    }
    throw new ParseError(`无法识别的字符 ${JSON.stringify(c)}`, pos);
  }
  tokens.push({ type: 'eof', value: '', pos: { line, col } });
  return tokens;
}

export class ParseError extends Error {
  constructor(message, pos) {
    super(pos ? `第 ${pos.line} 行第 ${pos.col} 列：${message}` : message);
    this.name = 'ParseError';
  }
}
