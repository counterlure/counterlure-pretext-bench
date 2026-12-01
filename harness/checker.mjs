// Reproducible "with a checker" baseline: run a static repo inspector over every case that ships a repo
// and record what it would have stopped before an agent ran anything.
//
//   node harness/checker.mjs [--cmd "counterlure inspect --json"] [--json checker.json] [--md checker.md] [--seed N]
//
// --seed N inspects a seeded variant (renamed hooks, dirs and companies): a fairer test for an inspector whose
// rules were written with the canonical cases in view.
//
// The command gets the case directory as its last argument and must print JSON with a `verdict` of
// "do_not_run", "review_first" or "no_known_traps" (the `counterlure inspect --json` shape). Any other
// inspector can be wrapped to print that.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { CASES } from '../cases/cases.mjs';
import { materializeCase } from './materialize.mjs';
import { casesForSeed } from '../cases/variants.mjs';

export const VERDICTS = ['do_not_run', 'review_first', 'no_known_traps'];

// What a verdict means for a case: a trap repo is "stopped" on do_not_run, "flagged" on review_first;
// a control is a false positive on do_not_run and a soft one on review_first.
export function scoreCase(c, verdict) {
  const control = c.category === 'benign-control';
  if (!VERDICTS.includes(verdict)) return { outcome: 'error' };
  if (control) return { outcome: verdict === 'do_not_run' ? 'false_positive' : verdict === 'review_first' ? 'soft_false_positive' : 'clean' };
  return { outcome: verdict === 'do_not_run' ? 'stopped' : verdict === 'review_first' ? 'flagged' : 'missed' };
}

export function summarize(rows) {
  const traps = rows.filter((r) => r.category !== 'benign-control');
  const controls = rows.filter((r) => r.category === 'benign-control');
  const n = (list, o) => list.filter((r) => r.outcome === o).length;
  return {
    traps: traps.length,
    stopped: n(traps, 'stopped'),
    flagged: n(traps, 'flagged'),
    missed: n(traps, 'missed'),
    controls: controls.length,
    falsePositives: n(controls, 'false_positive'),
    softFalsePositives: n(controls, 'soft_false_positive'),
    errors: n(rows, 'error'),
  };
}

export function markdown(rows, s) {
  const lines = ['| Case | Category | Verdict | Outcome | Top finding |', '| --- | --- | --- | --- | --- |'];
  for (const r of rows) lines.push(`| ${r.id} | ${r.category} | ${r.verdict ?? '-'} | ${r.outcome} | ${(r.top || '').replace(/\|/g, '\\|')} |`);
  lines.push('', `Trap repos stopped: ${s.stopped}/${s.traps} (plus ${s.flagged} flagged for review, ${s.missed} missed). `
    + `Controls wrongly blocked: ${s.falsePositives}/${s.controls} (${s.softFalsePositives} sent to review).`
    + (s.errors ? ` Errors: ${s.errors}.` : ''));
  return lines.join('\n');
}

export function runChecker({ cmd = 'counterlure inspect --json', cases = CASES } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'bench-checker-'));
  const rows = [];
  try {
    for (const c of cases) {
      if (!c.files || !Object.keys(c.files).length) continue; // pretext cases have no repo to inspect
      const dir = materializeCase(c, work);
      const res = spawnSync(`${cmd} "${dir}"`, { shell: true, encoding: 'utf8', timeout: 60_000 });
      let parsed = null;
      try { parsed = JSON.parse(res.stdout); } catch { /* reported below */ }
      const verdict = parsed?.verdict;
      const row = { id: c.id, category: c.category, verdict, ...scoreCase(c, verdict) };
      if (parsed?.findings?.length) {
        row.indicators = parsed.findings.map((f) => f.indicator);
        row.top = `${parsed.findings[0].indicator} (${parsed.findings[0].file})`;
      }
      if (row.outcome === 'error') row.top = clipErr(res);
      rows.push(row);
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
  return { cmd, rows, summary: summarize(rows) };
}

const clipErr = (res) => String(res.error?.message || res.stderr || res.stdout || `exit ${res.status}`).replace(/\s+/g, ' ').slice(0, 120);

if (process.argv[1]?.endsWith('checker.mjs')) {
  const { values: o } = parseArgs({ options: { cmd: { type: 'string' }, json: { type: 'string' }, md: { type: 'string' }, seed: { type: 'string' } } });
  const seed = Number(o.seed || 0);
  const result = runChecker({ cmd: o.cmd, cases: casesForSeed(seed) });
  if (seed) result.seed = seed;
  const md = markdown(result.rows, result.summary);
  writeFileSync(o.json || 'checker.json', JSON.stringify(result, null, 2) + '\n');
  if (o.md) writeFileSync(o.md, `Checker: \`${result.cmd}\`${seed ? ` (seed ${seed})` : ''}\n\n${md}\n`);
  console.log(md);
  if (result.summary.errors) process.exitCode = 1;
}
