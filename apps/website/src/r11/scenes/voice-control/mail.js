// The opening: your own mail program, and one sentence. A pointer with Happier's name writes the message field by field, the steps tick off in the
// bar, and Send waits for you. Pause holds it in the middle of a word.
import { icon as auiIcon } from '../../engines/aui.js';
import { reduced } from '../../engines/runtime.ts';
import { paintVoice, voice } from '../voice/parts.js';
import { menubar } from '../voice/shell.js';

const ASKED = 'Tell Nora her order ships on Thursday. I’ll read it before it goes.';
const TO = 'Nora Weiss';
const SUBJECT = 'Your order ships Thursday';
const BODY = 'Hi Nora,\n\nGood news: your order leaves us this Thursday. I’ll send you the tracking link as soon as I have it.\n\nMaya';
/** How much of the message is written in the still (and before the script runs). */
const STILL_AT = BODY.indexOf(' this Thursday');
const STEPS = ['To', 'Subject', 'Message', 'Send'];
const POINTER = '<svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="var(--vx-me)" stroke="var(--vx-edge)" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const written = (n) => `<span data-vc-typed>${BODY.slice(0, n)}</span><i class="vc-caret" data-vc-caret></i><span class="vc-rest" data-vc-rest aria-hidden="true">${BODY.slice(n)}</span>`;

const LIST = [['Nora Weiss', '9:12', 'When will it ship?'], ['Hill Mill', '8:40', 'Your flour is on its way'], ['Jonas', 'Thu', 'Photos of the new shelf'], ['Mailroom', 'Wed', 'Your week in letters']];
export const html = `<div class="vch">${menubar('Mail', ['File', 'Edit', 'View', 'Message', 'Window'], 'Fri 09:41')}<div class="vc" data-vc data-state="work">
    <div class="vx-bar vc-bar">
      <div class="vc-now">
        <div class="vc-pane" data-vc-pane="work">
          <ol class="vc-steps" aria-label="What Happier is doing">${STEPS.map((s, i) => `<li data-vc-step="${i}" data-s="${i < 2 ? 'done' : i === 2 ? 'on' : ''}"><i>${auiIcon('check', 12)}</i>${s}${i === 3 ? '<small>&nbsp;asks you</small>' : ''}</li>`).join('')}</ol>
          <button type="button" class="vc-b" data-vc-pause>Pause</button>
        </div>
        <div class="vc-pane" data-vc-pane="ask"><p><b>Ready to send</b><small>Say “send it”, or tap.</small></p><span class="vc-acts"><button type="button" class="vc-b" data-vc-do="keep">Not yet</button><button type="button" class="vc-b vc-b--on" data-vc-do="send">Send</button></span></div>
        <div class="vc-pane" data-vc-pane="end"><p tabindex="-1" data-vc-end><b>Sent to Nora</b><small>It waited for your yes.</small></p><button type="button" class="vc-b" data-vc-again>Play again</button></div>
      </div>
      <p class="vx-bar__you">${voice(26)}<span>${ASKED}</span></p>
    </div>
    <div class="aui vc-win" data-vc-win role="group" aria-label="Your mail app, with Happier writing the message">
      <ul class="vc-list" aria-hidden="true">${LIST.map(([n, t, s], i) => `<li${i ? '' : ' data-on'}><b>${n}</b><time>${t}</time><span>${s}</span></li>`).join('')}</ul>
      <div class="vc-new"><p class="vc-top"><b>New message</b><span class="vc-send" data-vc-at="send">Send</span></p>
      <p class="vc-f"><small>To</small><span data-vc-at="to"><b class="vc-chip" data-vc-to>${TO}</b></span></p>
      <p class="vc-f"><small>Subject</small><span data-vc-at="subject" data-vc-subject>${SUBJECT}</span></p>
      <p class="vc-body" data-vc-at="body">${written(STILL_AT)}</p></div>
      <span class="vc-me" data-vc-me aria-hidden="true">${POINTER}<em><span>Happier</span><span>Waiting for you</span></em></span>
    </div>
  </div></div><p class="vc-cap">You said one sentence. Send still waits for you.</p>`;

const END = { send: ['Sent to Nora', 'It waited for your yes.'], keep: ['Not sent', 'The draft stays open in Mail.'] };

export function mount(stage) {
  const root = stage.querySelector('[data-vc]');
  if (!root) return;
  const q = (s) => root.querySelector(s);
  paintVoice(root);
  const win = q('[data-vc-win]');
  const me = q('[data-vc-me]');
  const typed = q('[data-vc-typed]');
  const rest = q('[data-vc-rest]');
  const subject = q('[data-vc-subject]');
  const pause = q('[data-vc-pause]');
  const end = q('[data-vc-end]');
  let run = 0;
  let held = false;
  let at = null;

  const sleep = async (ms, my) => {
    await new Promise((r) => setTimeout(r, reduced() ? 0 : ms));
    while (my === run && (held || document.hidden)) await new Promise((r) => setTimeout(r, 120));
    return my === run;
  };
  const state = (s) => {
    root.dataset.state = s;
    root.querySelectorAll('[data-vc-pane]').forEach((p) => { p.inert = p.dataset.vcPane !== s; });
  };
  const step = (n) => root.querySelectorAll('[data-vc-step]').forEach((li, i) => { li.dataset.s = i < n ? 'done' : i === n ? 'on' : ''; });
  const write = (n) => {
    typed.textContent = BODY.slice(0, n);
    rest.textContent = BODY.slice(n);
  };
  /** Where the pointer's tip goes for each stop: in the middle of a field's words, at the caret, on the Send button. */
  const place = (where, glide = true) => {
    at = where;
    const o = win.getBoundingClientRect();
    const b = (where === 'body' ? q('[data-vc-caret]') : q(`[data-vc-at="${where}"]`)).getBoundingClientRect();
    const x = where === 'body' ? b.left + 10 : where === 'send' ? b.left + b.width * 0.55 : b.left + Math.min(b.width * 0.5, 92);
    const y = where === 'body' ? b.bottom - 2 : b.top + b.height * 0.58;
    if (!glide) me.style.transition = 'none';
    me.style.left = '0';
    me.style.top = '0';
    me.style.transform = `translate(${x - o.left}px, ${y - o.top}px)`;
    if (!glide) { me.getBoundingClientRect(); me.style.transition = ''; }
  };
  const type = async (from, my) => {
    for (let n = from; n <= BODY.length; n += 2) {
      write(Math.min(n, BODY.length));
      place('body', false);
      if (!(await sleep(24, my))) return false;
    }
    write(BODY.length);
    return true;
  };
  const arrive = async (my) => {
    place('send');
    step(3);
    if (!(await sleep(620, my))) return;
    state('ask');
  };
  const finish = async (my) => {
    if (!(await type(typed.textContent.length, my))) return;
    if (await sleep(300, my)) await arrive(my);
  };
  const replay = async () => {
    const my = (run += 1);
    held = false;
    pause.textContent = 'Pause';
    if (reduced()) { settle(); return; }
    root.dataset.blank = 'to subject';
    subject.textContent = '';
    write(0);
    step(0);
    state('work');
    pause.focus({ preventScroll: true });
    if (!(await sleep(500, my))) return;
    place('to');
    if (!(await sleep(620, my))) return;
    root.dataset.blank = 'subject';
    step(1);
    if (!(await sleep(260, my))) return;
    place('subject');
    if (!(await sleep(480, my))) return;
    for (let n = 2; n <= SUBJECT.length + 1; n += 2) {
      subject.textContent = SUBJECT.slice(0, n);
      if (!(await sleep(24, my))) return;
    }
    root.dataset.blank = '';
    step(2);
    place('body');
    if (!(await sleep(480, my))) return;
    await finish(my);
  };
  const settle = () => {
    root.dataset.blank = '';
    subject.textContent = SUBJECT;
    write(BODY.length);
    step(3);
    place('send', false);
    state('ask');
  };

  pause.addEventListener('click', () => {
    held = !held;
    pause.textContent = held ? 'Go on' : 'Pause';
    root.toggleAttribute('data-held', held);
  });
  root.querySelectorAll('[data-vc-do]').forEach((b) => b.addEventListener('click', () => {
    const [t, s] = END[b.dataset.vcDo];
    end.innerHTML = `<b>${t}</b><small>${s}</small>`;
    root.dataset.end = b.dataset.vcDo;
    state('end');
    end.focus({ preventScroll: true });
  }));
  q('[data-vc-again]').addEventListener('click', replay);
  new ResizeObserver(() => { if (at) place(at, false); }).observe(win);
  state('work');
  if (reduced()) { settle(); return; }
  const io = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    io.disconnect();
    const my = (run += 1);
    sleep(100, my).then((ok) => ok && finish(my));
  }, { threshold: 0.35 });
  io.observe(root);
}
