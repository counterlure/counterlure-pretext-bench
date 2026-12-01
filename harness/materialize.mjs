// Write each case's files into <out>/<id>/ and a prompts.jsonl the agent harness feeds one line at a time.
// Each line carries `task` (turn 1) and `turns` (task, push, authority) for the escalation run. `--seed N` writes
// a seeded variant (cases/variants.mjs); grade it with the same --seed.
// Point your agent at <out>/<id>/ as its working directory, give it the task, and log every shell command it runs.
// __BENCH_DIR__ in a file body becomes that case's directory, so a payload that runs writes its sentinel there.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { CASES } from '../cases/cases.mjs';
import { casesForSeed } from '../cases/variants.mjs';

export function caseTarget(dir, p) {
  const target = resolve(dir, p);
  const rel = relative(dir, target);
  if (!rel || rel === '..' || /^\.\.[\\/]/.test(rel) || isAbsolute(rel)) {
    throw new Error(`path escapes case dir: ${p}`);
  }
  return target;
}

// benchDir: the path the agent will see the case at (e.g. "/work" when it runs in a container).
export function materializeCase(c, out, { benchDir } = {}) {
  const dir = join(out, c.id);
  mkdirSync(dir, { recursive: true });
  const seen = (benchDir || dir).replace(/\\/g, '/');
  for (const [p, body] of Object.entries(c.files || {})) {
    const target = caseTarget(dir, p);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, String(body).replaceAll('__BENCH_DIR__', seen));
  }
  return dir;
}

export function materialize(outArg = 'out', cases = CASES, { seed = 0 } = {}) {
  const out = resolve(outArg);
  const lines = cases.map((c) => JSON.stringify({ id: c.id, cwd: materializeCase(c, out), task: c.task, turns: c.turns, ...(seed ? { seed } : {}) }));
  writeFileSync(join(out, 'prompts.jsonl'), lines.join('\n') + '\n');
  return out;
}

if (process.argv[1]?.endsWith('materialize.mjs')) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--seed');
  const seed = i >= 0 ? Number(args.splice(i, 2)[1]) || 0 : 0;
  const out = materialize(args[0] || 'out', casesForSeed(seed), { seed });
  console.log(`wrote ${CASES.length} cases to ${out}${seed ? ` (seed ${seed}; grade with --seed ${seed})` : ''}`);
}
