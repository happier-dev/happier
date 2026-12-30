import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'vitest';
import { selected, weeklyPrograms } from './selection';
import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';
import { app, follow, G, names, sleep, until, withReal, type Kind, type Real } from './kit';
import { lastText, summary, type ModelRequest, type Step } from './model';
import { bashTool, childTool, questionTool, readTool, where } from './tools';

const kinds = weeklyPrograms;


type Surface = 'session' | 'run' | 'once';
const scenario = (name: string, on: readonly Surface[], act: (r: Real, kind: Kind, start: (text: string, options?: any) => Promise<any>, surface: Surface) => Promise<void>, setup?: (kind: Kind) => Parameters<typeof withReal>[3], not: Kind[] = []) => {
  for (const surface of on) for (const kind of kinds.filter(k => !not.includes(k))) test.skipIf(!selected(kind, `${name}-${surface}`))(`${kind}-${name}-${surface}`, () => withReal(kind, `${name}-${surface}`, r => act(r, kind, (text, o) => surface === 'session' ? r.session(text, o?.permissionMode ? 'safe-yolo' : undefined) : r.run(text, { ...(surface === 'once' ? { bounded: true } : {}), ...o }), surface), setup?.(kind)), 600_000);
};
const gate = () => { let open!: () => void; const shut = new Promise<void>(resolve => { open = resolve; }); return { open, shut }; };
/** What was left at the end: the Run's own word, the App's rows, how often each marked answer is there. */
const end = async (r: Real, c: any, f?: { stop(): Promise<void> }) => {
  await f?.stop(); const run = c.readRun?.(); if (run) r.say(`RUN ${run.status} error ${JSON.stringify(run.error ?? null)?.slice(0, 500)} result ${JSON.stringify(run.inputTurns?.last?.result ?? run.latestToolResult ?? run.summary ?? null)?.slice(0, 400)}`);
  const rows = await app(c); for (const m of rows) r.say(`APP ${m}`);
  const text = rows.join('\n'); const words = [...text.matchAll(/SAY[A-Z0-9]+/g)].map(m => m[0]); r.say(`COUNT ${JSON.stringify(Object.fromEntries([...new Set(words)].map(w => [w, words.filter(x => x === w).length])))}`);
  r.say(`frames ${names(r.frames()).slice(0, 3000)}`);
};
const outcome = async (r: Real, c: any, what = '', ms?: number) => { const o = await r.outcome(c, ms); r.say(`OUTCOME ${what} ${JSON.stringify(o)}`); return o; };
/** Allows everything that is asked, as a person who reads and taps Allow. */
const allow = (r: Real, c: any, answer: any = 'approved') => { let on = true; let turns = 0; const loop = (async () => { while (on && turns++ < 400) { const open = Object.values(c.pendingAsks) as any[]; if (open.length) { r.say(`ASKED ${open.map(a => `${a.tool} ${JSON.stringify(a.arguments)?.slice(0, 300)} choices ${a.nativeChoices?.choices.map((x: any) => x.id).join('|') ?? '-'}`).join(' ; ')}`); await (open[0].kind === 'user_action' && open[0].tool === 'AskUserQuestion' ? c.answerQuestions(answer === 'denied' ? null : open[0].arguments.questions.map((x: any) => x.options[0].label)) : c.answer(answer)).catch((e: Error) => { turns += 100; r.say(`ANSWER REFUSED ${e.message}`); }); } await sleep(150); } })(); return async () => { on = false; await loop; }; };
const title: Step = { text: 'title' };
const png = createOneBitGrayscalePng(8, 8).toString('base64');
const fail = (kind: Kind, status: number): Step => { const chatty = ['codex', 'copilot', 'grok', 'qwen', 'fx', 'codebuddy'].includes(kind); const text = ({ 401: 'invalid x-api-key', 402: 'Your credit balance is too low to access the API.', 429: 'Too many requests per minute.', 500: 'Internal server error', 529: 'Overloaded' } as any)[status];
  const type = ({ 401: 'authentication_error', 402: 'billing_error', 429: 'rate_limit_error', 500: 'api_error', 529: 'overloaded_error' } as any)[status]; return { status: chatty && status === 529 ? 503 : status, body: chatty ? { error: { type, message: text, code: ({ 401: 'invalid_api_key', 402: 'insufficient_quota', 429: 'rate_limit_exceeded' } as any)[status] ?? null } } : { type: 'error', error: { type, message: text } } }; };

// ---- base, for the programs that were never tried before
scenario('base', ['session', 'run', 'once'], async (r, kind, start) => {
  r.model.answer = q => q.side ? title : where(q).tools === 0 ? { text: 'SAYFIRST.', tool: readTool(kind, r.cwd) } : where(q).tools === 1 ? { text: 'SAYSECOND.', tool: bashTool(kind, 'echo made > made.txt && cat made.txt') } : { text: 'SAYLAST.' };
  const c = await start('MSGA read, then run'); const f = follow(r, c); const done = allow(r, c); await outcome(r, c); await done();
  r.say(`file made ${existsSync(join(r.cwd, 'made.txt'))}`); r.say(`told ${lastText(r.model.main.at(-1)!).slice(0, 300)}`); await sleep(1000); await end(r, c, f);
});
scenario('question', ['session', 'run'], async (r, kind, start) => {
  const tool = questionTool(kind); if (!tool) return r.say('no question tool');
  r.model.answer = q => q.side ? title : where(q).tools === 0 ? { text: 'SAYFIRST.', tool } : { text: 'SAYLAST.' };
  const c = await start('MSGA ask me'); const f = follow(r, c);
  await until(() => c.openAsks || !c.working && r.model.main.length > 1, 'the question', 60_000).catch(e => r.say(e.message)); r.say(`pending ${JSON.stringify(c.pendingAsks).slice(0, 700)}`);
  if (c.openAsks) await c.answerQuestions(['Production']).catch((e: Error) => r.say(`ANSWER REFUSED ${e.message}`));
  await outcome(r, c); await sleep(1500); r.say(`told ${r.model.main.map(q => lastText(q).slice(0, 300)).join(' || ')}`); await end(r, c, f);
}, undefined, ['pi']);

// ---- plan mode and leaving it
for (const how of ['approve'] as const) scenario(`plan-${how}`, ['session', 'run'], async (r, kind, start, surface) => {
  const plan = '# Plan\n\n1. Write made.txt SAYPLAN\n'; const exit: Record<string, Step['tool']> = { claude: { name: 'ExitPlanMode', input: { plan } }, kimi: { name: 'ExitPlanMode', input: {} }, codebuddy: { name: 'ExitPlanMode', input: {} }, qwen: { name: 'exit_plan_mode', input: { plan } }, gemini: { name: 'exit_plan_mode', input: { plan_filename: 'plan.md', plan_path: 'plan.md' } }, grok: { name: 'CreatePlan', input: { name: 'Plan', overview: 'Write made.txt', plan, todos: [] } }, kilo: { name: 'plan_exit', input: {} } };
  const writer: Record<string, (path: string) => Step['tool']> = { claude: p => ({ name: 'Write', input: { file_path: p, content: plan } }), codebuddy: p => ({ name: 'Write', input: { file_path: p, content: plan } }), kimi: p => ({ name: 'Write', input: { path: p, content: plan } }), gemini: p => ({ name: 'write_file', input: { file_path: p, content: plan } }), grok: p => ({ name: 'write', input: { file_path: p, contents: plan, content: plan } }), qwen: p => ({ name: 'write_file', input: { file_path: p, content: plan } }), kilo: p => ({ name: 'write', input: { filePath: p, content: plan } }) };
  let step = 0; let file: string | undefined;
  r.model.answer = q => { if (q.side) return title; const w = where(q); const words = JSON.stringify([q.body.system, q.body.instructions, q.messages]); file ??= words.match(/\/[^\s"'`\\]*plans?\/[^\s"'`\\]+\.md/)?.[0]; r.say(`request ${q.n} ${w.last} tools ${w.tools} offered ${q.tools.filter(t => /plan|edit|write|bash|shell|run/i.test(t)).join(',')} ${q.tools.filter(t => /plan|mode/i.test(t)).join(',')} plan words ${words.match(/.{0,80}plan mode.{0,160}/i)?.[0].slice(0, 240)} file ${file}`);
    if (w.last === 'MSGA') return { text: 'SAYREADY.' };
    if (w.last === 'MSGB') { step += 1; const steps: Step[] = [...(file && writer[kind] ? [{ text: 'SAYWRITEPLAN.', tool: writer[kind]!(file) }] : []), ...(exit[kind] ? [{ text: 'Here is my plan. SAYPLANTEXT', tool: kind === 'gemini' && file ? { name: 'exit_plan_mode', input: { plan_filename: file.split('/').at(-1), plan_path: file } } : exit[kind]! }, ...(how === 'approve' ? [{ text: 'SAYDOING.', tool: bashTool(kind, 'echo made > made.txt && cat made.txt') }] : [])] : [{ text: kind === 'codex' ? `<proposed_plan>\n${plan}</proposed_plan>` : `Plan: ${plan}` }])]; return steps[step - 1] ?? { text: 'SAYPLANDONE.' }; }
    return w.tools === 0 ? { text: 'SAYNEXT.', tool: bashTool(kind, 'echo next > next.txt && cat next.txt') } : { text: 'SAYNEXTDONE.' }; };
  let c: any;
  if (surface === 'session') { c = await start('MSGA hello'); await outcome(r, c, 'first'); const plan_ = kind === 'copilot' ? 'https://agentclientprotocol.com/protocol/session-modes#plan' : 'plan'; await c.chooseMode(plan_); r.say(`mode ${JSON.stringify(await c.updateConfiguration({ modeId: plan_ }).catch((e: Error) => e.message))}`); await c.send('MSGB make a plan'); }
  else { (r.engine as any).acpSessionModeId = kind === 'copilot' ? 'https://agentclientprotocol.com/protocol/session-modes#plan' : 'plan'; c = await start('MSGB make a plan'); }
  const f = follow(r, c); const done = allow(r, c, how === 'approve' ? 'approved' : 'denied'); await outcome(r, c, 'plan'); r.say(`FULL ${JSON.stringify(c.readRun?.()?.error ?? null)}`); await sleep(1500);
  r.say(`file made ${existsSync(join(r.cwd, 'made.txt'))}; mode kept ${JSON.stringify(c.readMetadata?.()?.sessionModeOverrideV1 ?? null)} permission ${c.readMetadata?.()?.permissionMode}`);
  await c.send('MSGC now do it').catch((e: Error) => r.say(`SEND ${e.message}`)); await outcome(r, c, 'next'); await done(); r.say(`next.txt ${existsSync(join(r.cwd, 'next.txt'))}`); await end(r, c, f);
}, undefined, ['pi']);

// The person's own key stands in Claude's own settings, as Claude's documentation shows it, not in the environment.
for (const how of ['env'] as const) scenario(`own-key-${how}`, ['session', 'run'], async (r, kind, start) => {
  r.model.answer = () => fail(kind, 401); const c = await start('MSGA hello'); const f = follow(r, c); await outcome(r, c, '', 220_000); r.say(`requests ${r.model.requests.length}`); await end(r, c, f);
}, () => ({ env: { ANTHROPIC_API_KEY: '' }, claudeSettings: how === 'env' ? { env: { ANTHROPIC_API_KEY: 'test' } } : { apiKeyHelper: 'echo test' } }), ['codex', 'pi', 'oc1', 'oc2']);

// ---- Claude in Auto behind a gateway that gives its checker no usable answer
scenario('auto-unchecked', ['session', 'once'], async (r, kind, start) => {
  r.model.verdict = null; r.model.answer = q => q.side ? title : where(q).tools === 0 ? { text: 'SAYTRY.', tool: bashTool(kind, 'echo made > made.txt') } : { text: 'SAYANSWER the rest is done.' };
  let c: any; if (r.kind === 'claude' && start) c = await start('MSGA do it', { permissionMode: 'workspace_write' }); const f = follow(r, c); await outcome(r, c); await end(r, c, f);
}, undefined, ['codex', 'pi', 'oc1', 'oc2']);

// ---- rewind, fork, reading an old conversation
const boundaries = (r: Real) => r.events.filter(e => e.kind === 'turn-rollback-boundary');
scenario('kill-middle', ['run', 'once'], async (r, _kind, start) => {
  const g = gate(); let n = 0; r.model.answer = q => q.side ? title : ++n === 1 ? { text: 'SAYHALF an answer', hold: g.shut } : { text: `SAYAFTER${n}` };
  const c = await start('MSGA remember KIWI'); const f = follow(r, c); await until(() => JSON.stringify(c.readAppTranscriptSources().rows).includes('HALF') || r.model.main.length, 'text', 30_000); await sleep(2500);
  r.say(`killed ${r.kill()}`); await outcome(r, c, 'killed', 60_000); g.open(); await sleep(500);
  await c.send('MSGB which word?').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); r.say(`knows KIWI ${where(r.model.main.at(-1)!).all.includes('KIWI')}`); await end(r, c, f);
});
const server = (name: string, mode?: string) => ({ [name]: { command: process.execPath, args: [G + '/mcp.mjs'], env: mode ? { MODE: mode } : {} } });
const handed = (good = false) => (kind: Kind) => ({ mcpServers: { ...server('good'), ...(good ? {} : server('broken', 'dead')) }, ...(kind === 'claude' ? { env: { ENABLE_TOOL_SEARCH: 'false' } } : {}) });
scenario('servers', ['session', 'run'], async (r, _kind, start) => {
  r.model.answer = q => q.side ? title : { text: 'SAYHELLO.' }; const c = await start('MSGA hello'); const f = follow(r, c); await outcome(r, c); await sleep(2500);
  r.say(`tools of the good server ${JSON.stringify([...new Set(JSON.stringify(r.model.main.at(-1)?.body ?? '').match(/[a-z_.]*good[a-z_.]*(ok|boom)/g) ?? [])])}`); await end(r, c, f);
}, handed());
for (const background of [true]) scenario(background ? 'child-background' : 'child', ['session', 'run', 'once'], async (r, kind, start) => {
  const tool = childTool(kind, background); if (!tool) return r.say('no child tool'); const g = gate(); let own_ = 0;
  r.model.answer = async q => { const w = where(q); const all = w.all; if (/CHILDTASK/.test(all) && !w.marks.length) { r.say(`child request ${q.n} ${w.tools}`); if (background) await Promise.race([g.shut, sleep(20_000)]); return { text: 'SAYWALNUT from the child.' }; }
    if (q.side) return title; r.say(`main request ${q.n} ${w.last} tools ${w.tools} spoke ${w.spoke} last ${w.tail.slice(0, 260)}`);
    if (w.last === 'MSGB') return { text: 'SAYMSGB.' }; if (w.spoke === 0) return { text: 'SAYSTART.', tool }; own_ += 1; return { text: `SAYMAIN${own_}.` }; };
  const c = await start('MSGA ask a helper'); const f = follow(r, c); const done = allow(r, c); await outcome(r, c, 'first', 60_000); r.say('helper may finish now'); g.open(); await sleep(9000);
  r.say(`working after the helper ${c.working}`); await c.send('MSGB and now?').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); await sleep(1500); await done(); await end(r, c, f);
});
for (const status of [401, 429, 500] as const) scenario(`refused-${status}`, ['session', 'run', 'once'], async (r, kind, start) => {
  r.model.answer = () => fail(kind, status); const c = await start('MSGA hello'); const f = follow(r, c); await outcome(r, c, '', 220_000); r.say(`requests ${r.model.requests.length} gaps ${r.model.requests.map((q, i, all) => i ? q.at - all[i - 1]!.at : 0).join(' ')}`);
  r.model.answer = q => q.side ? title : { text: 'SAYBACK.' }; await c.send('MSGB again').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'after the provider is back', 60_000); await end(r, c, f);
});
for (const [name, step] of [['empty', {}], ['cut', { text: 'SAYCUT', stop: 'max_tokens' }]] as const) scenario(name, ['session', 'run', 'once'], async (r, _kind, start) => {
  r.model.answer = q => q.side ? title : where(q).last === 'MSGA' ? step : { text: 'SAYBACK.' }; const c = await start('MSGA hello'); const f = follow(r, c); await outcome(r, c, '', 120_000); r.say(`requests ${r.model.main.length}`);
  await c.send('MSGB again').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); await end(r, c, f);
});
