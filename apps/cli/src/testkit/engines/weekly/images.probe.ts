import { join } from 'node:path';
import { test } from 'vitest';
import { selected, weeklyPrograms } from './selection';
import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';
import { app, follow, names, sleep, until, withReal, type Kind, type Real } from './kit';
import { lastText, summary, type Step } from './model';
const kinds = weeklyPrograms;

const scenario = (name: string, act: (r: Real, kind: Kind) => Promise<void>, setup?: (kind: Kind) => Parameters<typeof withReal>[3], for_: Kind[] = kinds) => {
  for (const kind of kinds.filter(k => for_.includes(k))) test.skipIf(!selected(kind, name))(`${kind}-${name}`, () => withReal(kind, name, r => act(r, kind), setup?.(kind)), 600_000);
};
const end = async (r: Real, f: { stop(): Promise<void> }, c: any) => { await f.stop(); for (const m of await app(c)) r.say(`APP ${m}`); r.say(`frames ${names(r.frames())}`); };
const png = createOneBitGrayscalePng(8, 8).toString('base64');

scenario('picture-refused', async (r, kind) => {
  let n = 0; r.model.answer = q => q.side ? { text: 'title' } : ++n === 1 ? { text: 'ready' } : { status: 400, body: kind === 'codex' ? { error: { type: 'invalid_request_error', message: 'This model does not support image inputs.', code: 'image_unsupported' } } : { type: 'error', error: { type: 'invalid_request_error', message: 'messages.2.content.1.image: this model does not support image input' } } };
  const c = await r.session('no picture yet'); const f = follow(r, c); r.say(`outcome ${JSON.stringify(await r.outcome(c))}`);
  r.picture.next = { base64: png }; await c.send('what is this?'); r.say(`outcome ${JSON.stringify(await r.outcome(c, 60_000))}`);
  await end(r, f, c);
}, () => ({ pictures: true }));
scenario('overflow-picture', async (r, kind) => {
  let n = 0; r.model.answer = q => { if (q.side && /title/i.test(JSON.stringify(q.body.system ?? '').slice(0, 1500))) return { text: 'title' }; const s = summary(q); if (s) { r.say(`SUMMARY request ${q.n}`); return s; }
    return ++n === 1 ? { text: 'A long answer with many words in it. '.repeat(9000), input: 90_000 } : n === 2 ? kind === 'codex' ? { stop: 'failed:context_length_exceeded' } : { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1213462 tokens > 1000000 maximum' } } } : { text: `Answer ${n} after shortening.` }; };
  const c = await r.session('no picture yet'); const f = follow(r, c); r.say(`outcome ${JSON.stringify(await r.outcome(c))}`);
  r.picture.next = { base64: png }; await c.send('what is this?'); r.say(`outcome ${JSON.stringify(await r.outcome(c, 100_000))}`); r.picture.next = null;
  await c.send('and now?').catch(e => r.say(e.message)); r.say(`outcome ${JSON.stringify(await r.outcome(c, 60_000))}`); await end(r, f, c);
}, () => ({ pictures: true }));

// The program dies in the very first turn, after a finished step: does the next message still know the first one and the step?
