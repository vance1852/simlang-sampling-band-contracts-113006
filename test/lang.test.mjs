import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/lang/parser.mjs';
import { tokenize, ParseError } from '../src/lang/lexer.mjs';
import { evalExpression } from '../src/dsp/expr.mjs';
import { compileProgram } from '../src/dsp/compiler.mjs';
import { FilterRegistry } from '../src/dsp/registry.mjs';

test('词法：识别数字、标识符、<= 与注释', () => {
  const tokens = tokenize('source arm rate 12 band [0,5] phase 0; observe o = downsample arm to 4 delay <= 3; # 注释\n');
  assert.ok(tokens.some((t) => t.value === '<='));
  assert.ok(tokenize('# only comment').every((t) => t.type === 'eof'));
});

test('语法：兼容 fixtures/program.txt 的三行旧语法', () => {
  const ast = parseProgram('source arm rate 12 band [0,5] phase 0;\n' +
    'observe slow = downsample arm to 4 keep [0,1] delay <= 3;\n' +
    'observe shift = downsample arm to 4 phase 1 keep [0,1] delay <= 3;');
  assert.equal(ast.sources[0].rate, 12);
  assert.deepEqual(ast.sources[0].band, [0, 5]);
  assert.equal(ast.observes[0].delayBound, 3);
  assert.equal(ast.observes[1].phase, 1);
  assert.equal(ast.observes[0].source, 'arm');
});

test('语法：完整声明 filter/target/observe/alert', () => {
  const ast = parseProgram(
    'filter anti taps [1/(2*sqrt(3)), 1/2, 1/(2*sqrt(3))] need 3 delay 2;\n' +
    'target desk history 4 delay 3 sourceFilter polyphase;\n' +
    'observe slow = downsample arm to 4 phase 0 keep [0,1] filter anti target desk delay <= 3;\n' +
    'alert sway = on slow band [0,1] window 2 threshold 1.2 deadline 2;');
  assert.equal(ast.filters[0].taps.length, 3);
  assert.equal(ast.targets[0].history, 4);
  assert.equal(ast.observes[0].filter, 'anti');
  assert.equal(ast.alerts[0].threshold, 1.2);
});

test('语法：非法频带与未知子句报错；非整数速率比在编译期报错', () => {
  assert.throws(() => parseProgram('source a rate 12 band [5,2];'), ParseError);
  assert.throws(() => parseProgram('source a rate 12 band [0,5] bogus 1;'), ParseError);
  const ast = parseProgram('source a rate 12 band [0,5]; observe o = downsample a to 7 keep [0,1];');
  assert.throws(() => compileProgram(ast, new FilterRegistry(), {}), /速率比/);
});

test('表达式：安全求值 taps，不允许任意标识符', () => {
  assert.ok(Math.abs(evalExpression('1/(2*sqrt(3))') - 1 / (2 * Math.sqrt(3))) < 1e-15);
  assert.equal(evalExpression('1/2'), 0.5);
  assert.equal(evalExpression('-2 + PI'), Math.PI - 2);
  assert.throws(() => evalExpression('process.exit(0)'), ParseError);
});
