import { test } from 'vitest';
import { selected, weeklyPrograms } from './selection';
import { app, sleep, withReal, type Kind } from './kit';
for (const kind of weeklyPrograms) test.skipIf(!selected(kind, 'half-once'))(`${kind}-half-once`, () => withReal(kind, 'half-once', async r => {
  let n = 0; r.model.answer = q => q.side && kind !== 'codex' ? { text: 'title' } : ++n <= 2 ? { text: `half ${n} of an answer`, drop: 'middle' } : { text: 'All of the answer.' };
  const c = await r.run('hello', { bounded: true }); r.say(`outcome ${JSON.stringify(await r.outcome(c, 120_000))}`); await sleep(500); const run = c.readRun() as any;
  r.say(`RESULT ${run?.status} ${JSON.stringify(run?.inputTurns?.last?.result ?? run?.latestToolResult ?? run?.summary ?? null)?.slice(0, 500)}`); for (const m of await app(c)) r.say(`APP ${m}`);
}), 200_000);
