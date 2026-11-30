// 命令行入口：compile / replay / demo。
import { readFile } from 'node:fs/promises';
import { parseProgram } from './lang/parser.mjs';
import { FilterRegistry } from './dsp/registry.mjs';
import { compileProgram } from './dsp/compiler.mjs';
import { replayRecords, replayOsl } from './runtime/replay.mjs';
import { demo } from './demo.mjs';

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'compile') return runCompile(rest[0] ?? 'programs/workbench.osl', rest);
  if (command === 'replay') return runReplay(rest[0] ?? 'fixtures');
  if (command === 'demo') return runDemo();
  usage();
}

function usage() {
  console.log('用法：node src/cli.mjs <compile|replay|demo> [参数]');
  process.exit(1);
}

async function runCompile(path, rest) {
  const text = await readFile(path, 'utf8');
  const knownTones = rest.includes('--tones')
    ? rest[rest.indexOf('--tones') + 1].split(',').map(Number)
    : [];
  const compiled = compileProgram(parseProgram(text), new FilterRegistry(), { knownTones });
  console.log(JSON.stringify(compiled, null, 2));
}

async function runReplay(folder) {
  const report = await replayRecords(folder);
  console.log(JSON.stringify(report, null, 2));
}

async function runDemo() {
  const report = await demo();
  console.log(report.text);
  if (process.argv.includes('--json')) console.log(JSON.stringify(report.data, null, 2));
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});

export { replayOsl };
