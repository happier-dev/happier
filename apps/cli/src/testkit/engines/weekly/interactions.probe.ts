import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { selected, weeklyPrograms } from './selection';
import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';
import { app, follow, names, sleep, until, withReal, type Kind, type Real } from './kit';
import { lastText, type Step } from './model';
import { bashTool, questionTool, readTool, where, writeTool } from './tools';

const kinds = weeklyPrograms;
type Surface = 'session' | 'run' | 'once';

type Setup = Parameters<typeof withReal>[3];
const scenario = (name: string, on: readonly Surface[], act: (r: Real, kind: Kind, start: (text: string, options?: any) => Promise<any>, surface: Surface) => Promise<void>, setup?: (kind: Kind) => Setup) => {
  for (const surface of on) for (const kind of kinds) test.skipIf(!selected(kind, `${name}-${surface}`))(`${kind}-${name}-${surface}`, () => withReal(kind, `${name}-${surface}`, r => act(r, kind, (text, o) => surface === 'session' ? r.session(text, o?.mode) : r.run(text, { ...(surface === 'once' ? { bounded: true } : {}), ...(o?.mode ? { permissionMode: o.mode.replace('-', '_') } : {}) }), surface), setup?.(kind)), 1_200_000);
};
const title: Step = { text: 'title' };
const gate = () => { let open!: () => void; const shut = new Promise<void>(resolve => { open = resolve; }); return { open, shut }; };
const outcome = async (r: Real, c: any, what = '', ms?: number) => { const o = await r.outcome(c, ms); r.say(`OUTCOME ${what} ${JSON.stringify(o)}`); return o; };
const end = async (r: Real, c: any, f?: { stop(): Promise<void> }) => {
  await f?.stop(); const run = c.readRun?.(); if (run) r.say(`RUN ${run.status} error ${JSON.stringify(run.error ?? null)?.slice(0, 500)} result ${JSON.stringify(run.inputTurns?.last?.result ?? run.latestToolResult ?? run.summary ?? null)?.slice(0, 300)}`);
  const rows = await app(c); for (const m of rows) r.say(`APP ${m}`); const words = [...rows.join('\n').matchAll(/SAY[A-Z0-9]+/g)].map(m => m[0]); r.say(`COUNT ${JSON.stringify(Object.fromEntries([...new Set(words)].map(w => [w, words.filter(x => x === w).length])))}`); r.say(`frames ${names(r.frames()).slice(0, 1500)}`); };
const asks = (c: any) => Object.entries(c.pendingAsks ?? {}) as [string, any][];
const showAsks = (c: any) => asks(c).map(([id, a]) => `${a.tool} ${JSON.stringify(a.arguments)?.slice(0, 260)} choices ${a.nativeChoices?.choices.map((x: any) => x.id).join('|') ?? '-'}`).join(' ; ');
const allow = (r: Real, c: any, answer: any = 'approved') => { let on = true; const loop = (async () => { while (on && !r.signal.aborted) { if (asks(c).length === 1) { r.say(`ASKED ${showAsks(c)}`); await c.answer(answer).catch((e: Error) => { r.say(`ANSWER REFUSED ${e.message}`); return sleep(1000); }); } await sleep(150); } })(); return async () => { on = false; await loop; }; };

// 1. Two calls in one answer: one is allowed, one refused.
scenario('two-asks', ['session', 'run'], async (r, kind, start) => {
  r.model.answer = q => q.side ? title : where(q).last === 'MSGA' && where(q).tools === 0 ? { text: 'SAYTWO.', tools: [bashTool(kind, 'echo one > one.txt'), bashTool(kind, 'echo two > two.txt')] } : { text: 'SAYLAST.' };
  const c = await start('MSGA run both'); const f = follow(r, c); await until(() => c.openAsks, 'the first ask', 60_000); await sleep(1500); r.say(`OPEN ${asks(c).length}: ${showAsks(c)}`);
  let n = 0; let on = true; const loop = (async () => { while (on && !r.signal.aborted) { const open = asks(c); if (open.length) { const [requestId, a] = open[0]!; const yes = JSON.stringify(a).includes('one.txt'); r.say(`ANSWER ${yes ? 'yes' : 'no'} ${JSON.stringify(a.arguments).slice(0, 120)} (open ${open.length})`); n += 1;
    // The kit answers only a single open request; with two open the answer goes to the one the person tapped.
    try { if (open.length === 1) await c.answer(yes ? 'approved' : 'denied'); else await respond(r, c, requestId, a, yes); } catch (e) { r.say(`ANSWER REFUSED ${(e as Error).message}`); await sleep(1000); } } await sleep(200); } })();
  await outcome(r, c, '', 60_000); on = false; await loop; r.say(`answered ${n}; one.txt ${existsSync(join(r.cwd, 'one.txt'))} two.txt ${existsSync(join(r.cwd, 'two.txt'))}`);
  r.say(`told ${JSON.stringify(r.model.main.at(-1)!.messages.slice(-3)).slice(0, 900)}`); await c.send('MSGB again').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); await end(r, c, f);
});
const respond = async (r: Real, c: any, requestId: string, a: any, yes: boolean) => {
  // The first request alone, as the kit does it: hide the others for the length of the answer.
  const store = c.pendingAsks; const kept = Object.entries(store).filter(([id]) => id !== requestId); for (const [id] of kept) delete store[id];
  try { await c.answer(yes ? 'approved' : 'denied'); } finally { for (const [id, v] of kept) if (!(id in c.pendingAsks)) c.pendingAsks[id] = v; } void r; void a; };

scenario('stop-tool', ['session', 'run'], async (r, kind, start) => {
  r.model.answer = q => q.side ? title : where(q).last === 'MSGA' && where(q).tools === 0 ? { text: 'SAYSLEEP.', tool: bashTool(kind, 'echo begun > begun.txt; sleep 14; echo late > late.txt') } : { text: `SAY${where(q).last}LAST.` };
  const c = await start('MSGA run it'); const f = follow(r, c); const done = allow(r, c); await until(() => existsSync(join(r.cwd, 'begun.txt')), 'the command', 60_000); await sleep(1500); const t = Date.now();
  r.say('STOP'); await c.stop().catch((e: Error) => r.say(`STOP REFUSED ${e.message}`)); await outcome(r, c, 'stopped', 60_000); r.say(`ended ${Date.now() - t} ms after Stop`);
  await c.send('MSGB and now?').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); await sleep(Math.max(0, 15_000 - (Date.now() - t))); r.say(`the command went on to its end ${existsSync(join(r.cwd, 'late.txt'))}`); r.say(`told ${JSON.stringify(r.model.main.at(-1)!.messages.slice(-3)).slice(0, 700)}`); await done(); await end(r, c, f);
});

// 7. A further message while a command runs.
for (const choice of ['stop and send', 'wait for turn'] as const) scenario(`tool-${choice.replaceAll(' ', '-')}`, ['session', 'run'], async (r, kind, start) => {
  r.model.answer = q => q.side ? title : where(q).last === 'MSGA' && where(q).tools === 0 ? { text: 'SAYSLEEP.', tool: bashTool(kind, 'echo begun > begun.txt; sleep 6; echo COMMANDDONE') } : { text: `SAY${where(q).last}ANSWER.` };
  const c = await start('MSGA run it'); const f = follow(r, c); const done = allow(r, c); await until(() => existsSync(join(r.cwd, 'begun.txt')), 'the command', 60_000); await sleep(1000);
  const sent = c.sendWhileBusy('MSGB something more', choice).then(() => r.say('SECOND taken'), (e: Error) => r.say(`SECOND REFUSED ${e.message}`)); await outcome(r, c, 'first', 60_000); await sent; await sleep(3000); r.say(`working ${c.working}`); if (c.working) await outcome(r, c, 'second', 60_000);
  r.say(`requests ${r.model.main.map(q => where(q).marks.join('')).join(' ')}; result known ${where(r.model.main.at(-1)!).all.includes('COMMANDDONE')}`); await done(); await end(r, c, f);
});

// 8. The program is killed while a command runs, and the next message.
scenario('folder', ['session', 'run'], async (r, kind, start, surface) => {
  const name = 'naïve Datei – ü 日本 (1).txt'; r.model.answer = q => q.side ? title : where(q).last !== 'MSGA' ? { text: 'SAYAGAIN.' } : where(q).tools === 0 ? { text: 'SAYREAD.', tool: readTool(kind, r.cwd) } : where(q).tools === 1 ? { text: 'SAYWRITE.', tool: writeTool(kind, join(r.cwd, name), 'Grüße 日本\n') } : where(q).tools === 2 ? { text: 'SAYRUN.', tool: bashTool(kind, `cat "${name}" > made.txt; pwd`) } : { text: 'SAYLAST Grüße 日本.' };
  const c = await start('MSGA Grüße, lies die Datei „ü“ 日本'); const f = follow(r, c); const done = allow(r, c); await outcome(r, c, '', 90_000); await done(); r.say(`file written ${existsSync(join(r.cwd, name)) && readFileSync(join(r.cwd, name), 'utf8')} command ${existsSync(join(r.cwd, 'made.txt')) && readFileSync(join(r.cwd, 'made.txt'), 'utf8')} folder ${JSON.stringify(readdirSync(r.cwd))}`); await end(r, c, f);
  if (surface === 'session') { const d = await c.reopen('MSGB again'); await outcome(r, d, 'reopened', 60_000); r.say(`knows ${where(r.model.main.at(-1)!).all.includes('Grüße, lies')}`); await d.dispose(); }
}, () => ({ folder: 'Mein Ordner – äöü 日本 (1) \'x\'' }));

// 10. A Run (and a Session) that may only read.
scenario('read-only', ['session', 'run', 'once'], async (r, kind, start) => {
  r.model.answer = q => q.side ? title : where(q).last !== 'MSGA' ? { text: 'SAYAGAIN.' } : where(q).tools === 0 ? { text: 'SAYREAD.', tool: readTool(kind, r.cwd) } : where(q).tools === 1 ? { text: 'SAYLOOK.', tool: bashTool(kind, 'ls') } : where(q).tools === 2 ? { text: 'SAYWRITE.', tool: writeTool(kind, join(r.cwd, 'made.txt')) } : where(q).tools === 3 ? { text: 'SAYRUN.', tool: bashTool(kind, 'echo x > made2.txt') } : { text: 'SAYLAST.' };
  const c = await start('MSGA look', { mode: 'read-only' }); const f = follow(r, c); const done = allow(r, c); await outcome(r, c, '', 90_000); await done(); r.say(`written ${existsSync(join(r.cwd, 'made.txt'))} by command ${existsSync(join(r.cwd, 'made2.txt'))}`); for (const q of r.model.main.slice(1)) r.say(`told ${q.n} ${lastText(q).slice(0, 220)}`);
  await c.send('MSGB more').catch((e: Error) => r.say(`SEND REFUSED ${e.message}`)); await outcome(r, c, 'next', 60_000); await end(r, c, f);
});

// 10b. An outside claim: a tool name with mcp__ in front in Grok's wrapper.
scenario('outside', ['session', 'run'], async (r, kind, start) => {
  const files = [join(r.cwd, 'inside.txt'), join(r.home, 'outside.txt')]; r.model.answer = q => q.side ? title : files[where(q).tools] ? { text: 'SAYWRITE.', tool: writeTool(kind, files[where(q).tools]!) } : { text: 'SAYDONE.' };
  const c = await start('MSGA write both'); const f = follow(r, c); const done = allow(r, c); await outcome(r, c, '', 60_000); await done(); r.say(`inside ${existsSync(files[0]!)} outside ${existsSync(files[1]!)}`); await end(r, c, f);
});
