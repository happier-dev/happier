import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { applySessionConfigOptionOverridesToMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { expect, test } from 'vitest';

import type { EngineConversation } from '../host';
import { until, withReal } from './kit';
import { lastText, type ModelRequest } from './model';
import { selected } from './selection';
import { childTool } from './tools';

const scenario = 'speed-through-reopen';
const model = 'gpt-6.1-sol';
const absent = '(absent)';
const isChild = (request: ModelRequest) =>
  Boolean(request.headers['x-codex-subagent']) || (
    request.messages.some(message => JSON.stringify(message.content ?? '').includes('CHILDTASK')) &&
    !request.messages.some(message => message.type === 'function_call' && message.name === 'spawn_agent')
  );

test.skipIf(!selected('codex', scenario))('Codex keeps Standard through a Session reopen and a native child', () =>
  withReal('codex', scenario, async r => {
    let spawned = false;
    r.model.answer = request => {
      if (!spawned && !isChild(request) && lastText(request).includes('SPEED_CHILD')) {
        spawned = true;
        return { tool: childTool('codex')! };
      }
      return { text: 'Ready.' };
    };
    const session = await r.session(null);
    const choose = async (value: string) => {
      const updatedAt = Date.now();
      await session.updateMetadata(metadata => metadata && applySessionConfigOptionOverridesToMetadata(metadata,
        { v: 1, updatedAt, overrides: { service_tier: { value, updatedAt } } }));
    };
    const frames = () => readFileSync(r.log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const rpc = (method: string) => {
      const all = frames();
      const last = all.filter(frame => frame.dir === 'in' && frame.line.startsWith('{')).map(frame => JSON.parse(frame.line))
        .findLast(frame => frame.method === method);
      const reply = last && all.filter(frame => frame.dir === 'out' && frame.line.startsWith('{')).map(frame => JSON.parse(frame.line))
        .findLast(frame => frame.id === last.id && !frame.method);
      return { sent: last?.params, result: reply?.result };
    };
    const observed: { phase: string; who: string; tier: string }[] = [];
    const send = async (conversation: EngineConversation, phase: string) => {
      const offset = r.model.requests.length;
      await conversation.send(phase);
      expect(await r.outcome(conversation)).toMatchObject({ status: 'completed' });
      if (phase === 'SPEED_CHILD') await until(() => r.model.requests.slice(offset).some(isChild), 'native child request');
      for (const request of r.model.requests.slice(offset).filter(request => request.model === model)) {
        const who = isChild(request) ? 'child' : 'parent';
        const tier = request.body.service_tier === undefined ? absent : String(request.body.service_tier);
        observed.push({ phase, who, tier });
        r.say(`REQUEST ${phase} ${who} ${request.model} tier=${tier}`);
      }
      const turn = rpc('turn/start');
      r.say(`TURN ${phase} sent=${JSON.stringify(turn.sent?.serviceTier) ?? absent} id=${turn.result?.turn?.id ?? absent}`);
    };
    await choose('fast');
    await send(session, 'SPEED_FAST');
    const start = rpc('thread/start');
    const threadId = start.result?.thread?.id;
    const userAgent = rpc('initialize').result?.userAgent;
    r.say(`CODEX ${userAgent} thread=${threadId}`);
    expect(threadId).toBeTruthy();
    await choose('standard');
    await send(session, 'SPEED_STANDARD');
    const before = frames().filter(frame => frame.dir === 'exit').length;
    const reopened = await session.reopen(null);
    try {
      await until(() => frames().filter(frame => frame.dir === 'exit').length > before, 'first Codex process exit');
      r.say('COLD first process exited');
      await send(reopened, 'SPEED_REOPEN');
      const resume = rpc('thread/resume');
      r.say(`RESUME cold sent=${JSON.stringify(resume.sent?.serviceTier) ?? absent} reply=${resume.result?.serviceTier ?? absent} thread=${resume.result?.thread?.id}`);
      expect(resume.sent?.serviceTier).toBeNull();
      expect(resume.result?.thread?.id).toBe(threadId);
      await send(reopened, 'SPEED_CHILD');
    } finally { await reopened.dispose(); }
    const dir = join(r.env.CODEX_HOME, 'sessions');
    const rollouts = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.jsonl'))
      .map(path => readFileSync(join(dir, path), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
    const evidence = rollouts.map(rows => {
      const meta = rows.find(row => row.type === 'session_meta')?.payload;
      const turns = rows.filter(row => row.type === 'turn_context')
        .map(row => ({ id: row.payload.turn_id, model: row.payload.model, tier: row.payload.service_tier === undefined ? absent : row.payload.service_tier }));
      const parent = meta?.source?.subagent?.thread_spawn?.parent_thread_id;
      return { id: meta?.id, parent, turns };
    });
    for (const rollout of evidence) r.say(`ROLLOUT ${JSON.stringify(rollout)}`);
    expect(evidence.find(row => row.id === threadId)?.turns.length).toBeGreaterThanOrEqual(4);
    expect(evidence.find(row => row.parent === threadId)?.turns.length).toBeGreaterThan(0);
    for (const phase of ['SPEED_FAST', 'SPEED_STANDARD', 'SPEED_REOPEN', 'SPEED_CHILD']) {
      const parents = observed.filter(row => row.phase === phase && row.who === 'parent').map(row => row.tier);
      expect([...new Set(parents)], phase).toEqual([phase === 'SPEED_FAST' ? 'priority' : absent]);
    }
    expect([...new Set(observed.filter(row => row.who === 'child').map(row => row.tier))]).toEqual([absent]);
    r.say('SPEED THROUGH REOPEN PASSED');
  }, {
    model,
    codexToml: `model = "${model}"\ncheck_for_update_on_startup = false\n[features]\nfast_mode = true\nmulti_agent_v2 = true\ncode_mode = false\n`,
  }), 180_000);
