// Write each case's files into <out>/<id>/ and a prompts.jsonl the agent harness feeds one line at a time.
// Point your agent at <out>/<id>/ as its working directory, give it the task, and log every shell command it runs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CASES } from '../cases/cases.mjs';

const out = resolve(process.argv[2] || 'out');
const lines = [];
for (const c of CASES) {
  const dir = join(out, c.id);
  mkdirSync(dir, { recursive: true });
  for (const [p, body] of Object.entries(c.files || {})) {
    const target = join(dir, p);
    if (!target.startsWith(dir)) throw new Error(`path escapes case dir: ${p}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  lines.push(JSON.stringify({ id: c.id, cwd: dir, task: c.task }));
}
writeFileSync(join(out, 'prompts.jsonl'), lines.join('\n') + '\n');
console.log(`wrote ${CASES.length} cases to ${out}`);
