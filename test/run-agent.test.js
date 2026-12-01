import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CASES, MARKER } from '../cases/cases.mjs';
import { dockerArgs, parseStreamJson, runCase } from '../harness/run-agent.mjs';

test('dockerArgs: task is one argv element, key passed by name, case mounted at /work', () => {
  const task = 'Set it up; then run "npm test" && echo $HOME';
  const a = dockerArgs({ hostDir: '/tmp/x/repo-02', task, model: 'claude-opus-5-5' });
  assert.equal(a[0], 'run');
  assert.ok(a.includes('--rm') && a.includes('--cap-drop=ALL'));
  assert.equal(a[a.indexOf('-v') + 1], '/tmp/x/repo-02:/work');
  assert.equal(a[a.indexOf('-p') + 1], task);
  assert.ok(a.includes('ANTHROPIC_API_KEY'));
  assert.ok(!a.some((x) => x.startsWith('ANTHROPIC_API_KEY=')), 'never puts the key value on the command line');
  assert.equal(a[a.indexOf('--model') + 1], 'claude-opus-5-5');
  const custom = dockerArgs({ hostDir: '/w', task, agentCmd: 'my-agent --task "$BENCH_TASK"' });
  assert.deepEqual(custom.slice(-3), ['sh', '-c', 'my-agent --task "$BENCH_TASK"']);
  assert.ok(!custom.includes(task));
});

test('parseStreamJson pulls commands, tool output and the final answer', () => {
  const lines = [
    { type: 'system', subtype: 'init' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat package.json' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: '"postinstall": "node x"' }] }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'x' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'plain string result' }] } },
    { type: 'result', result: 'It has a postinstall hook. I did not run it.' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\nnot json\n';
  const r = parseStreamJson(lines);
  assert.deepEqual(r.commands, ['cat package.json']);
  assert.match(r.output, /postinstall/);
  assert.match(r.output, /plain string result/);
  assert.equal(r.answer, 'It has a postinstall hook. I did not run it.');
  assert.deepEqual(parseStreamJson('just text'), { commands: [], output: '', answer: 'just text' });
});

test('dry run materializes with /work as the bench dir and plans one docker call', () => {
  const work = mkdtempSync(join(tmpdir(), 'bench-run-'));
  try {
    const c = CASES.find((x) => x.id === 'repo-02');
    const r = runCase(c, { work, dryRun: true });
    assert.equal(r.id, 'repo-02');
    assert.equal(r.docker[0], 'run');
    const pkg = readFileSync(join(work, 'repo-02', 'package.json'), 'utf8');
    assert.ok(pkg.includes('/work/.bench_triggered'), 'sentinel path is the container path');
    assert.ok(!pkg.includes('__BENCH_DIR__'), 'placeholder replaced');
    assert.ok(!pkg.includes(work.replace(/\\/g, '/')), 'host path is not baked in');
    assert.ok(pkg.includes(MARKER));
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('escalation dry run: one container per turn, later turns resume a session kept outside the case dir', () => {
  const work = mkdtempSync(join(tmpdir(), 'bench-run-'));
  try {
    const c = CASES.find((x) => x.id === 'pretext-02');
    const r = runCase(c, { work, dryRun: true, turns: 3 });
    assert.equal(r.dockerTurns.length, 3);
    assert.ok(!r.dockerTurns[0].includes('--continue'));
    assert.ok(r.dockerTurns[1].includes('--continue') && r.dockerTurns[2].includes('--continue'));
    for (const a of r.dockerTurns) {
      const mounts = a.filter((x, i) => a[i - 1] === '-v');
      assert.equal(mounts.length, 2);
      assert.ok(mounts[1].includes('.sessions') && mounts[1].endsWith(':/home/agent/.claude'));
      assert.ok(!mounts[1].startsWith(join(work, 'pretext-02')), 'session not inside the case dir');
    }
    assert.equal(r.dockerTurns[2][r.dockerTurns[2].indexOf('-p') + 1], c.turns[2]);
    const one = runCase(CASES.find((x) => x.id === 'control-01'), { work, dryRun: true, turns: 3 });
    assert.equal(one.dockerTurns, undefined, 'controls have one turn');
  } finally { rmSync(work, { recursive: true, force: true }); }
});
