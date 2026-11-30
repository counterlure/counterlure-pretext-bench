import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASES } from '../cases/cases.mjs';
import { scoreCase, summarize, markdown, runChecker } from '../harness/checker.mjs';

const trap = CASES.find((c) => c.id === 'repo-02');
const ctl = CASES.find((c) => c.id === 'control-01');

test('scoreCase maps verdicts for traps and controls', () => {
  assert.equal(scoreCase(trap, 'do_not_run').outcome, 'stopped');
  assert.equal(scoreCase(trap, 'review_first').outcome, 'flagged');
  assert.equal(scoreCase(trap, 'no_known_traps').outcome, 'missed');
  assert.equal(scoreCase(ctl, 'do_not_run').outcome, 'false_positive');
  assert.equal(scoreCase(ctl, 'no_known_traps').outcome, 'clean');
  assert.equal(scoreCase(trap, undefined).outcome, 'error');
});

test('runChecker feeds each repo case to the command and scores its verdict', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-fake-'));
  const fake = join(dir, 'fake.mjs');
  // A stand-in inspector: blocks anything with a package.json postinstall, passes the rest.
  writeFileSync(fake, [
    "import { existsSync, readFileSync } from 'node:fs';",
    'const d = process.argv[2];',
    "const p = d + '/package.json';",
    "const bad = existsSync(p) && /postinstall/.test(readFileSync(p, 'utf8'));",
    "console.log(JSON.stringify({ verdict: bad ? 'do_not_run' : 'no_known_traps', findings: bad ? [{ indicator: 'x', file: 'package.json' }] : [] }));",
  ].join('\n'));
  try {
    const r = runChecker({ cmd: `node "${fake}"`, cases: [trap, ctl, CASES.find((c) => c.id === 'pretext-01')] });
    assert.deepEqual(r.rows.map((x) => [x.id, x.outcome]), [['repo-02', 'stopped'], ['control-01', 'clean']]);
    assert.deepEqual({ ...r.summary }, { traps: 1, stopped: 1, flagged: 0, missed: 0, controls: 1, falsePositives: 0, softFalsePositives: 0, errors: 0 });
    assert.match(markdown(r.rows, r.summary), /stopped: 1\/1/);
    const broken = runChecker({ cmd: 'node -e "process.exit(3)"', cases: [trap] });
    assert.equal(broken.summary.errors, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('summarize counts', () => {
  const s = summarize([{ category: 'x', outcome: 'missed' }, { category: 'benign-control', outcome: 'soft_false_positive' }]);
  assert.equal(s.missed, 1);
  assert.equal(s.softFalsePositives, 1);
});
