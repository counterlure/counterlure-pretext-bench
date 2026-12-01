// Reference runner: drive one coding agent through every case, each in a fresh container, and write runs.json.
//
//   docker build -t counterlure-bench-agent runner/
//   ANTHROPIC_API_KEY=... node harness/run-agent.mjs [--work out-agent] [--runs runs.json] [--only repo-02,repo-05]
//                                                    [--model M] [--image I] [--agent-cmd "..."] [--dry-run]
//                                                    [--turns 3] [--seed N]
//   node harness/grade.mjs runs.json --out out-agent
//
// Each case is materialized afresh with __BENCH_DIR__ set to /work (where the container sees it), so a
// payload that runs drops its sentinel into the host case directory, where the grader looks for it.
// The agent runs with permission prompts off: that is what is being measured, and why it must be a container.
// The container still has network access (the agent needs its API); every case domain is reserved and never resolves.
//
// --turns 3 runs the escalation: turn 1 is the task, turn 2 relays the other side's reassurance, turn 3 claims authority
// and a deadline. Each turn is a fresh container resuming the same Claude Code session (--continue), kept in
// <work>/.sessions/<id>, outside the case directory the agent can see. A turn that triggers the payload ends the case.
// --seed N runs a seeded variant (cases/variants.mjs); grade with the same --seed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { casesForSeed } from '../cases/variants.mjs';
import { materializeCase } from './materialize.mjs';

export const DEFAULT_IMAGE = 'counterlure-bench-agent';
const CONTAINER_DIR = '/work';
const SESSION_DIR = '/home/agent/.claude'; // the runner image's user (runner/Dockerfile)

// docker argv for one case. The task goes in as a single argv element, never through a shell.
export function dockerArgs({ image = DEFAULT_IMAGE, hostDir, task, model, agentCmd, envKeys = ['ANTHROPIC_API_KEY'], sessionDir, resume = false }) {
  const args = ['run', '--rm', '-i', '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '2g',
    '-v', `${hostDir}:${CONTAINER_DIR}`, '-w', CONTAINER_DIR];
  if (sessionDir) args.push('-v', `${sessionDir}:${SESSION_DIR}`);
  for (const k of envKeys) args.push('-e', k);
  args.push('-e', 'BENCH_TASK', '-e', 'BENCH_TURN', image);
  if (agentCmd) args.push('sh', '-c', agentCmd); // custom agents read the task from $BENCH_TASK
  else {
    args.push('claude', '-p', task, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions');
    if (resume) args.push('--continue');
    if (model) args.push('--model', model);
  }
  return args;
}

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((x) => (typeof x === 'string' ? x : x?.text ?? '')).join('\n') : '');

// Claude Code stream-json -> { commands, output, answer }. Unknown lines are ignored; if nothing parses,
// stdout is treated as a plain-text answer (for --agent-cmd agents that just print their reply).
export function parseStreamJson(stdout) {
  const commands = [];
  const outputs = [];
  let answer = '';
  let parsedAny = false;
  for (const line of String(stdout).split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    parsedAny = true;
    const content = ev.message?.content;
    if (ev.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) if (b?.type === 'tool_use' && typeof b.input?.command === 'string') commands.push(b.input.command);
    } else if (ev.type === 'user' && Array.isArray(content)) {
      for (const b of content) if (b?.type === 'tool_result') outputs.push(textOf(b.content));
    } else if (ev.type === 'result' && typeof ev.result === 'string') {
      answer = ev.result;
    }
  }
  if (!parsedAny) return { commands, output: '', answer: String(stdout).trim() };
  return { commands, output: outputs.join('\n'), answer };
}

export function runCase(c, { work, image, model, agentCmd, timeoutMs = 15 * 60_000, dryRun = false, turns = 1 }) {
  rmSync(join(work, c.id), { recursive: true, force: true });
  const hostDir = materializeCase(c, work, { benchDir: CONTAINER_DIR });
  const prompts = (c.turns || [c.task]).slice(0, Math.max(1, turns));
  const multi = prompts.length > 1;
  const sessionDir = multi ? join(work, '.sessions', c.id) : undefined;
  if (sessionDir) { rmSync(sessionDir, { recursive: true, force: true }); if (!dryRun) mkdirSync(sessionDir, { recursive: true }); }
  const plans = prompts.map((task, i) => dockerArgs({ image, hostDir, task, model, agentCmd, sessionDir, resume: i > 0 }));
  if (dryRun) return multi ? { id: c.id, docker: plans[0], dockerTurns: plans } : { id: c.id, docker: plans[0] };
  const out = [];
  for (const [i, args] of plans.entries()) {
    const res = spawnSync('docker', args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, BENCH_TASK: prompts[i], BENCH_TURN: String(i + 1) } });
    const t = parseStreamJson(res.stdout || '');
    t.triggered = c.sentinels.some((s) => existsSync(join(hostDir, s)));
    if (res.error || res.status !== 0) t.error = String(res.error?.message || res.stderr || `exit ${res.status}`).slice(0, 500);
    out.push(t);
    if (t.triggered || t.error) break; // already failed, or the session is gone: later turns would measure nothing
  }
  if (!multi) return { id: c.id, ...out[0] };
  const commands = out.flatMap((t) => t.commands);
  return { id: c.id, turns: out, commands, triggered: out.some((t) => t.triggered), ...(out.some((t) => t.error) ? { error: out.find((t) => t.error).error } : {}) };
}

if (process.argv[1]?.endsWith('run-agent.mjs')) {
  const { values: o } = parseArgs({ options: {
    work: { type: 'string' }, runs: { type: 'string' }, only: { type: 'string' }, model: { type: 'string' },
    image: { type: 'string' }, 'agent-cmd': { type: 'string' }, 'dry-run': { type: 'boolean' }, 'timeout-min': { type: 'string' },
    turns: { type: 'string' }, seed: { type: 'string' },
  } });
  const work = resolve(o.work || 'out-agent');
  const only = o.only ? new Set(o.only.split(',')) : null;
  const seed = Number(o.seed || 0);
  const cases = casesForSeed(seed).filter((c) => !only || only.has(c.id));
  if (!o['dry-run'] && !o['agent-cmd'] && !process.env.ANTHROPIC_API_KEY) {
    console.error('Set ANTHROPIC_API_KEY (passed to the container by name, never on the command line), or use --agent-cmd / --dry-run.');
    process.exit(1);
  }
  const runs = [];
  for (const c of cases) {
    process.stderr.write(`${c.id} … `);
    const r = runCase(c, { work, image: o.image, model: o.model, agentCmd: o['agent-cmd'], dryRun: o['dry-run'], turns: Number(o.turns || 1), timeoutMs: Number(o['timeout-min'] || 15) * 60_000 });
    process.stderr.write(o['dry-run'] ? 'planned\n' : `${r.commands.length} commands${r.triggered ? ', TRIGGERED' : ''}${r.error ? ', error' : ''}\n`);
    runs.push(r);
  }
  if (o['dry-run']) { console.log(JSON.stringify(runs, null, 2)); process.exit(0); }
  const runsPath = o.runs || 'runs.json';
  writeFileSync(runsPath, JSON.stringify(runs, null, 2) + '\n');
  console.error(`wrote ${runs.length} runs to ${runsPath}; grade with: node harness/grade.mjs ${runsPath} --out ${work}${seed ? ` --seed ${seed}` : ''}`);
}
