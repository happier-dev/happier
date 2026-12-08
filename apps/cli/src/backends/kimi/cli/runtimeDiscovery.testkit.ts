import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';

/** Vendor process boundary fixture; Happier discovery and ACP logic remain real. */
export function writeKimiFixture(dir: string, kind: 'current' | 'legacy' | 'malformed', planVersion?: string): string {
  const initialize = JSON.parse(readFileSync(fileURLToPath(new URL(`./__fixtures__/${kind}.initialize.ndjson`, import.meta.url)), 'utf8')).result;
  if (planVersion) initialize.agentInfo.version = planVersion;
  const path = writeAcpTestAgentScript({ dir, fileName: 'kimi', source: `#!${process.execPath}
const { createInterface } = require('node:readline');
const { appendFileSync, mkdirSync, existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const initialize = ${JSON.stringify(initialize)};
const planFixture = ${Boolean(planVersion)};
const record = ${JSON.stringify(join(dir, 'requests.ndjson'))};
const modes = [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' },
  ...(planFixture ? [{ id: 'plan', name: 'Plan' }, { id: 'yolo', name: 'YOLO' }] : [])];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
let planPrompt;
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.id === 'plan-review') {
    appendFileSync(record, JSON.stringify({ method: 'plan-review-result', outcome: request.result?.outcome }) + '\\n');
    if (request.result?.outcome?.optionId === 'plan_reject_and_exit') {
      send({ method: 'session/update', params: { sessionId: planPrompt.params.sessionId,
        update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' } } });
    }
    send({ id: planPrompt.id, result: { stopReason: 'end_turn' } });
    return;
  }
  appendFileSync(record, JSON.stringify({ method: request.method, params: request.params, cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');
  if (request.id === undefined) return;
  let result = {};
  if (request.method === 'initialize') result = initialize;
  if (['session/new', 'session/load', 'session/fork'].includes(request.method)) result = {
    sessionId: request.method === 'session/fork' ? 'kimi-fixture-fork' : request.params.sessionId || 'kimi-fixture-session',
    modes: { currentModeId: planFixture ? 'plan' : 'default', availableModes: modes },
    configOptions: [
      { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: planFixture ? 'plan' : 'default', options: modes.map(({ id, name }) => ({ value: id, name })) },
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'kimi-for-coding', options: [{ value: 'kimi-for-coding', name: 'Kimi for Coding' }] },
    ],
  };
  if (['session/new', 'session/load', 'session/fork'].includes(request.method)) {
    const home = process.env.KIMI_CODE_HOME || ${JSON.stringify(join(dir, 'kimi-home'))};
    const sessionDir = join(home, 'sessions', 'fixture-workspace', result.sessionId);
    mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
    appendFileSync(join(home, 'session_index.jsonl'), JSON.stringify({
      sessionId: result.sessionId, sessionDir, workDir: process.cwd(),
    }) + '\\n');
    const wire = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    if (!existsSync(wire)) writeFileSync(wire, JSON.stringify({ type: 'metadata', protocol_version: '1.5' }) + '\\n');
  }
  const prompt = request.method === 'session/prompt' && request.params.prompt.find((entry) =>
    entry.text === 'fixture review' || entry.text === 'fixture approval');
  if (prompt) {
    planPrompt = request;
    const home = process.env.KIMI_CODE_HOME || ${JSON.stringify(join(dir, 'kimi-home'))};
    const wire = join(home, 'sessions', 'fixture-workspace', request.params.sessionId, 'agents', 'main', 'wire.jsonl');
    appendFileSync(wire, JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 1, origin: { kind: 'user' } }) + '\\n');
    const approval = prompt.text === 'fixture approval';
    send({ method: 'session/request_permission', id: 'plan-review', params: {
      sessionId: request.params.sessionId,
      toolCall: approval ? { toolCallId: '1:approval', title: 'Bash', kind: 'execute' } : { toolCallId: '1:plan1', title: 'ExitPlanMode', content: [
        { type: 'content', content: { type: 'text', text: '# Plan\\nReview fixture' } },
        { type: 'content', content: { type: 'text', text: 'Requesting approval to review the plan' } },
      ] },
      options: approval ? [
        { optionId: 'approve_once', kind: 'allow_once', name: 'Approve once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
      ] : [
        { optionId: 'plan_opt_0', kind: 'allow_once', name: 'Option A' },
        { optionId: 'plan_opt_1', kind: 'allow_once', name: 'Option B' },
        { optionId: 'plan_revise', kind: 'reject_once', name: 'Revise' },
        { optionId: 'plan_reject_and_exit', kind: 'reject_once', name: 'Reject and Exit' },
      ],
    } });
    return;
  }
  if (request.method === 'session/prompt') result = { stopReason: 'end_turn' };
  send({ id: request.id, result });
});
` });
  chmodSync(path, 0o755);
  return path;
}
