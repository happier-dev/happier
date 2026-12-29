import { test } from 'vitest';
import { app, follow, names, sleep, until, withReal, type Kind } from './kit';
import { summary, type Step } from './model';
import { selected, weeklyPrograms } from './selection';

const LONG = 'A long answer with many words in it. '.repeat(9000);

function tooLong(kind: Kind): Step {
  if (kind === 'codex') return { stop: 'failed:context_length_exceeded' };
  return {
    status: 400,
    body: {
      type: 'error',
      error: { type: 'invalid_request_error', message: 'prompt is too long: 1213462 tokens > 1000000 maximum' },
    },
  };
}

for (const kind of weeklyPrograms) {
  test.skipIf(!selected(kind, 'overflow-stop'))(`${kind}-overflow-stop`, () => withReal(kind, 'overflow-stop', async r => {
    let n = 0;
    let releaseSummary!: () => void;
    const pendingSummary = new Promise<void>(resolve => { releaseSummary = resolve; });
    r.model.answer = async q => {
      if (q.side && /title/i.test(JSON.stringify(q.body.system ?? '').slice(0, 1500))) return { text: 'title' };
      const answer = summary(q);
      if (answer) {
        r.say(`SUMMARY request ${q.n}`);
        await pendingSummary;
        return answer;
      }
      n += 1;
      r.say(`request ${q.n} is number ${n}`);
      if (n === 1) return { text: LONG, input: 90_000 };
      if (n === 2) return tooLong(kind);
      return { text: `Answer ${n} after shortening.` };
    };
    const c = await r.session('first');
    const f = follow(r, c);
    try {
      r.say(`outcome ${JSON.stringify(await r.outcome(c))}`);
      await c.send('second, which overflows');
      await until(() => r.model.requests.some(q => summary(q)), 'summary', 20_000).catch(e => r.say(String(e)));
      await sleep(500);
      r.say('STOP');
      await c.stop().catch(e => r.say(`stop: ${e.message}`));
      r.say(`outcome ${JSON.stringify(await r.outcome(c, 100_000))}`);
      releaseSummary();
      await sleep(1500);
      await c.send('third');
      r.say(`outcome ${JSON.stringify(await r.outcome(c, 240_000))}`);
      const last = JSON.stringify(r.model.main.at(-1)?.messages) ?? '';
      r.say(`last request has the summary ${last.includes('THESUMMARY')}, the long answer ${last.includes('many words')}, second ${last.split('second, which').length - 1}x`);
    } finally {
      releaseSummary();
      await f.stop();
    }
    for (const m of await app(c)) r.say(`APP ${m}`);
    r.say(`frames ${names(r.frames())}`);
    r.say(`sent ${names(r.sent().map(s => s.path ? { type: `${s.method} ${String(s.path).split('?')[0]}` } : s))}`);
  }), 600_000);
}
