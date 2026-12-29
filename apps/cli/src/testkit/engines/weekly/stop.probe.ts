import { test } from 'vitest';
import { cases } from './selection';
import { follow, app, sleep, until, withReal, } from './kit';
// A new Session each time: Stop during the first answer, then the next message at once.
test.skipIf(cases('stopfresh-').length > 0)('Stop race selection', () => {});
for (const [kind, name] of cases('stopfresh-')) test(`${kind}-${name}`, () => withReal(kind, name, async r => {
  let open!: () => void; const shut = new Promise<void>(x => { open = x; }); let first = true;
  r.model.answer = q => q.side ? { text: 'title' } : first ? (first = false, { text: 'one two three', hold: shut }) : { text: 'After the stop.' };
  const c = await r.session('count'); const f = follow(r, c); await until(() => JSON.stringify(c.readAppTranscriptSources().rows).includes('three'), 'text', 30_000).catch(e => r.say(String(e)));
  await c.stop(); await r.outcome(c, 30_000); open(); await c.send('and now?'); const o = await r.outcome(c, 90_000); await sleep(1200); await f.stop();
  r.say(`END ${o.status} ${o.reason} | ${(await app(c)).join(' / ').slice(0, 500)}`);
}), 300_000);
