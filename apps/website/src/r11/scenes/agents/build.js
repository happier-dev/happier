// Four pieces of one plan, each a wall of code written by another agent. Nothing moves until you approve; then they build side by side.
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

/** `brief` stands on the wall until the agent starts, `after` is the piece it waits for, `pace` its lines a second; Slack stops once with a question that the lead answers. */
const PIECES = [
  { id: 'claude', name: 'Claude Code', task: 'Discord rate limits', brief: 'One busy channel must never slow the others.', plan: 'Starts right away', branch: 'feat/discord-limits', pace: 4.2, code: ['export class ChannelQueue {', '  #waiting = new Map<string, Job[]>()', '', '  add(channel: string, job: Job) {', '    const line = this.#waiting.get(channel) ?? []', '    this.#waiting.set(channel, [...line, job])', '    if (line.length === 0) void this.#next(channel)', '  }', '', '  async #next(channel: string) {', '    const job = this.#waiting.get(channel)?.[0]', '    if (!job) return', '    const answer = await job.send()', '    if (answer.status === 429) {', '      await wait(answer.retryAfter)', '    } else {', '      this.#waiting.get(channel)?.shift()', '    }', '    return this.#next(channel)', '  }', '}', '', "it('one busy channel never slows the rest', async () => {", "  queue.add('orders', slow)", "  queue.add('kitchen', quick)", '  await expect(quick).toSettleBefore(slow)', '})'] },
  { id: 'codex', name: 'Codex', task: 'Slack thread replies', brief: 'Answer inside the thread, not under it.', plan: 'Starts right away', branch: 'feat/slack-threads', pace: 3.1, asks: 12, code: ['export async function reply(event: SlackEvent) {', '  const thread = event.thread_ts ?? event.ts', '  const session = await sessions.byThread(thread)', '  if (!session) return start(event)', '', '  await session.send({', '    text: event.text,', '    from: people.name(event.user),', '  })', '}', '', 'export function start(event: SlackEvent) {', '  return sessions.create({', '    title: firstLine(event.text),', '    thread: event.ts,', '    channel: event.channel,', '  })', '}', '', "it('answers in the thread', async () => {", '  await reply(message({ thread_ts: T1 }))', '  expect(sent.at(-1)?.thread_ts).toBe(T1)', '})', '', "it('starts a new one', async () => {", '  await reply(message())', '  expect(created).toHaveLength(1)', '})'] },
  { id: 'antigravity', name: 'Antigravity', task: 'Telegram media uploads', brief: 'Send photos and videos, not just words.', plan: 'After Discord', branch: 'feat/telegram-media', pace: 4.6, after: 0, code: ['export async function upload(file: Attachment) {', '  const kind = kindOf(file.type)', '  if (file.size > MAX[kind]) return tooLarge(file)', '', '  const form = new FormData()', "  form.set('chat_id', file.chat)", '  form.set(kind, await file.blob(), file.name)', '  form.set(', "    'caption',", '    shorten(file.caption, 1024),', '  )', '  return telegram.post(send[kind], form)', '}', '', 'const kindOf = (type: string) =>', "  type.startsWith('image/') ? 'photo'", "  : type.startsWith('video/') ? 'video'", "  : 'document'", '', "it('sends a photo as a photo', async () => {", "  await upload(picture('cake.jpg'))", "  expect(last.method).toBe('sendPhoto')", '})'] },
  { id: 'opencode', name: 'OpenCode', task: 'Docs for Channels v2', brief: 'Explain all three on one page.', plan: 'Last, when the rest is in', branch: 'docs/channels-v2', pace: 5.4, after: 2, code: ['# Channels', '', 'Talk to a session from the chat you', 'already have open.', '', '## Slack', '', 'Mention Happier in a channel. The', 'answer comes back in the same thread.', '', '## Discord', '', 'Each channel has its own queue, so a', 'busy one never slows down the others.', '', '## Telegram', '', 'Send photos, videos and files. They', 'arrive in the session as attachments.'] },
];
const DONE = ['PR #2493 · 64 passed', 'PR ready · 31 passed', 'PR ready · 22 passed', 'PR ready · links checked'], SETTLED = 0.62;
const QUESTION = ['Channel replies or threads?', 'The lead answers: threads, as in the brief.'], WAITS = 2.6, OWN = 6.5, REST = 7;
const SAYS = ['The lead’s plan: four tasks, each with an agent and a worktree. Nothing starts before you say so.', 'Approved. Everybody builds in a worktree of their own.', 'All four are back. The lead has marked the work ready for your review.'];
const code = (text) => `<p>${text ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;') : '&nbsp;'}</p>`;

export const html = `<div class="bld" data-s="run"><ol>${PIECES.map((p) => { const n = Math.round(p.code.length * SETTLED); return `<li data-e="${p.id}" data-s="run"><header><p class="bld__w">${mark(p.id)}<b>${p.name}</b></p><h3>${p.task}</h3><p class="bld__p"><span>${p.plan}</span></p></header><p class="bld__b">${p.brief}</p><div class="bld__c" aria-hidden="true"><div>${p.code.map((l, i) => (i < n ? code(l) : code(l).replace('<p>', '<p class="is-off">'))).join('')}</div></div><footer><code>${p.branch}</code>${p.asks ? `<p class="bld__q"><span>${QUESTION[0]}</span></p>` : ''}</footer></li>`; }).join('')}</ol>
  <div class="bld__g"><p aria-live="polite">${SAYS[1]}</p><button type="button" class="go" inert>Building…</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bld'), columns = [...el.querySelectorAll('li')].map((li, i) => ({ li, piece: PIECES[i], lines: [...li.querySelectorAll('.bld__c p')], roll: li.querySelector('.bld__c > div'), box: li.querySelector('.bld__c'), note: li.querySelector('.bld__p span'), ask: li.querySelector('.bld__q span'), shown: -1 }));
  const says = el.querySelector('.bld__g p'), key = el.querySelector('.bld__g button'); let started = STILL ? 0.01 : 0;
  // When each piece starts and ends, in seconds after you approve.
  const times = []; PIECES.forEach((p, i) => { const from = p.after === undefined ? 0.3 : times[p.after][1] + 0.4; times[i] = [from, from + p.code.length / p.pace + (p.asks ? WAITS : 0)]; });
  const over = Math.max(...times.map(([, end]) => end));
  const scene = timeline({ el, still: 6.2, frame(t) {
    if (!STILL) { if (!started && t > OWN) started = t; else if (started && t > started + over + REST) { started = 0; scene.t = 0; t = 0; } }
    const run = started ? t - started : -1;
    columns.forEach((col, i) => {
      const { piece } = col, [from, end] = times[i], stop = piece.asks ? piece.asks / piece.pace + from : Infinity, waits = run > stop && run < stop + WAITS, own = run - from - (run >= stop ? Math.min(WAITS, run - stop) : 0);
      const n = run < from ? 0 : Math.min(piece.code.length, Math.floor(own * piece.pace)), state = run >= end ? 'done' : waits ? 'ask' : run >= from ? 'run' : started ? 'wait' : 'plan';
      if (n !== col.shown) { col.shown = n; col.lines.forEach((p, k) => p.classList.toggle('is-off', k >= n)); const height = col.lines[0].offsetHeight; col.roll.style.transform = `translateY(${-Math.max(0, n * height - col.box.clientHeight + 22)}px)`; }
      if (col.li.dataset.s !== state) col.li.dataset.s = state;
      set(col.note, state === 'done' ? DONE[i] : state === 'run' || state === 'ask' ? 'Building' : piece.plan);
      if (col.ask) { col.ask.parentElement.style.opacity = clamp(waits ? 1 : run > stop + WAITS && run < stop + WAITS + 1.8 ? 1 : 0); set(col.ask, run > stop + 1.5 ? QUESTION[1] : QUESTION[0]); }
    });
    const phase = run < 0 ? 'plan' : run > over ? 'done' : 'run'; if (el.dataset.s !== phase) { el.dataset.s = phase; set(key, phase === 'done' ? 'See it again' : phase === 'run' ? 'Building…' : 'Approve and start'); }
    set(says, SAYS[phase === 'plan' ? 0 : phase === 'run' ? 1 : 2]); key.inert = phase === 'run';
  } });
  key.onclick = () => { if (started) { started = 0; scene.t = 0; } else started = scene.t; if (STILL) { started = 0.01; scene.t = over + 1; } scene.redraw(); };
}
