// A vending machine for what you made. Every slot holds the same design in another form. Press one: the spiral turns, it drops into the
// tray, and beside the machine lies what you now have in your hand, code you can copy or a file with its size.
import { STILL, press, timeline } from '../scene.js';
import { swim } from './works.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** What comes out. With `code` it is text to copy, else a line about the file. */
const FORMS = [
  { id: 'react', slot: 'A1', name: 'React + Tailwind', tag: 'tsx', c: '#4cc3ff', file: 'SwimPoster.tsx', code: `export function SwimPoster() {
  return (
    <section className="grid gap-6
      p-[var(--space-4)] bg-[var(--night)]
      rounded-[var(--radius-card)]">
      <h1 className="text-8xl
        text-[var(--paper)]">Night swim</h1>
      <Moon className="text-[var(--accent)]" />
      <p>Friday 21 June, 22:00</p>
    </section>
  );
}` },
  { id: 'html', slot: 'A2', name: 'HTML + CSS', tag: 'html', c: '#ff7a4d', file: 'swim-poster.html', code: `<section class="swim">
  <h1>Night swim</h1>
  <p>Friday 21 June, 22:00</p>
</section>
<style>
  .swim {
    padding: var(--space-4);
    background: var(--night);
    border-radius: var(--radius-card);
  }
  .swim h1 { color: var(--paper); }
</style>` },
  { id: 'vue', slot: 'A3', name: 'Vue', tag: 'vue', c: '#4fd08d', file: 'SwimPoster.vue', code: `<template>
  <section class="swim">
    <h1>Night swim</h1>
    <p>Friday 21 June, 22:00</p>
  </section>
</template>
<style scoped>
  .swim {
    padding: var(--space-4);
    background: var(--night);
  }
</style>` },
  { id: 'svelte', slot: 'A4', name: 'Svelte', tag: 'svelte', c: '#ff5548', file: 'SwimPoster.svelte', code: `<section class="swim">
  <h1>Night swim</h1>
  <p>Friday 21 June, 22:00</p>
</section>
<style>
  .swim {
    padding: var(--space-4);
    background: var(--night);
    border-radius: var(--radius-card);
  }
</style>` },
  { id: 'css', slot: 'A5', name: 'CSS variables', tag: 'css', c: '#b28bff', file: 'tokens.css', code: `:root {
  --accent: #ffd39a;
  --night: #232a83;
  --paper: #fff3df;
  --radius-card: 18px;
  --space-4: 28px;
  --font-display: "Anton", sans-serif;
}
[data-mode="dark"] {
  --paper: #f2ebe3;
  --night: #14184f;
}` },
  { id: 'md', slot: 'A6', name: 'DESIGN.md', tag: 'md', c: '#f1ece2', file: 'DESIGN.md', code: `# Night swim

## Color
- accent #ffd39a: the moon, once
- paper on night; no pure white

## Type
- Anton for titles, Inter for text

## Space and shape
- 4 · 8 · 12 · 16 · 28 · 56
- Cards round to 18` },
  { id: 'png', slot: 'B1', name: 'PNG or JPEG', c: '#ffd84a', file: 'night-swim@2x.png', say: 'A picture at 1×, 2× or 3×. You see its real dimensions and size before you download it.' },
  { id: 'svg', slot: 'B2', name: 'SVG', c: '#7ad3c0', file: 'night-swim.svg', say: 'Shapes that stay sharp at any size.' },
  { id: 'pdf', slot: 'B3', name: 'PDF', c: '#ff8fb8', file: 'night-swim.pdf', say: 'One frame or the whole Work, printed on a connected Machine that runs managed Chromium.' },
  { id: 'zip', slot: 'B4', name: 'ZIP', c: '#d9b98a', file: 'night-swim.zip', say: 'Every frame at every width, in one download.' },
  { id: 'social', slot: 'B5', name: 'Social draft', c: '#ff9b3d', file: 'Draft in Social', say: 'The picture lies in the Composer with its alt text. You review it, and you post it.' },
  { id: 'live', slot: 'B6', name: 'Live page', c: '#8fd0ff', file: 'happier.dev/p/night-swim', say: 'A link anybody can open. It shows the version you chose until you update it.' },
];
const hi = (code) => esc(code).replace(/var\(--[a-z0-9-]+\)|--[a-z][a-z0-9-]*(?=:)/g, (m) => `<em>${m}</em>`);
const pack = (f) => (f.code ? `<span class="vm__pack vm__pack--code"><b>.${f.tag}</b><i></i><i></i><i></i><i></i></span>` : `<span class="vm__pack">${swim()}<b>${f.id === 'live' ? 'link' : f.id === 'social' ? 'post' : f.id}</b></span>`);
const longest = Math.max(...FORMS.map((f) => (f.code ? f.code.split('\n').length : 0)));

export const html = `<div class="vm">
  <div class="vm__in"><div class="vm__m">
    <div class="vm__glass">${FORMS.map((f, i) => `<button type="button" class="vm__s" aria-pressed="${!i}" aria-label="${f.name}" data-id="${f.id}" style="--c:${f.c}">${pack(f)}<svg class="vm__coil" viewBox="0 0 96 16" aria-hidden="true"><path d="M2 8q6-12 12 0t12 0 12 0 12 0 12 0 12 0 12 0 8 0" fill="none" stroke="#9aa3b8" stroke-width="3"/></svg><span>${f.slot}</span></button>`).join('')}</div>
    <div class="vm__side" aria-hidden="true"><b>${FORMS[0].slot}</b>${Array.from({ length: 9 }, () => '<i></i>').join('')}<u></u></div>
    <div class="vm__tray" aria-hidden="true"><span></span></div></div>
    <div class="vm__out"><p class="vm__name"><b>${FORMS[0].name}</b><span>${FORMS[0].file}</span><button type="button" data-copy>Copy</button></p><pre tabindex="0" aria-label="What came out" style="--lines:${longest}"><code>${hi(FORMS[0].code)}</code></pre><div class="vm__pic" hidden>${swim()}<p></p></div></div></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.vm'), $ = (s) => el.querySelector(s), slots = [...el.querySelectorAll('.vm__s')], shown = $('.vm__side b'), tray = $('.vm__tray span'), out = $('.vm__out'), pre = $('pre'), pic = $('.vm__pic'), copy = $('[data-copy]');
  let now = 0, used = false, next = 0.2, step = 0, falling = [];
  const give = () => { const f = FORMS[now]; $('.vm__name b').textContent = f.name; $('.vm__name span').textContent = f.file; copy.hidden = !f.code; copy.textContent = 'Copy'; pre.hidden = !f.code; pic.hidden = !!f.code; if (f.code) pre.firstElementChild.innerHTML = hi(f.code); else pic.querySelector('p').textContent = f.say; out.classList.remove('is-in'); void out.offsetWidth; out.classList.add('is-in'); };
  /** The spiral turns, a copy of the pack falls into the tray, and then you have it. */
  const buy = (i) => {
    falling.forEach(clearTimeout); falling = []; now = i; press(slots, i); shown.textContent = FORMS[i].slot; el.querySelectorAll('.vm__fly').forEach((x) => x.remove()); slots.forEach((s) => s.classList.remove('is-turning'));
    if (STILL) { tray.innerHTML = pack(FORMS[i]); return give(); }
    const slot = slots[i], from = slot.querySelector('.vm__pack').getBoundingClientRect(), m = $('.vm__m').getBoundingClientRect(), to = $('.vm__tray').getBoundingClientRect(), fly = document.createElement('i'); tray.innerHTML = ''; slot.classList.add('is-turning');
    fly.className = 'vm__fly'; fly.innerHTML = pack(FORMS[i]); fly.style.cssText = `left:${from.left - m.left}px;top:${from.top - m.top}px;--fall:${to.top - from.top + 6}px;--c:${FORMS[i].c}`; $('.vm__m').append(fly);
    falling.push(setTimeout(() => { fly.remove(); slot.classList.remove('is-turning'); tray.innerHTML = pack(FORMS[i]); tray.style.setProperty('--c', FORMS[i].c); give(); }, 900));
  };
  slots.forEach((s, i) => { s.onclick = () => { used = true; buy(i); }; });
  copy.onclick = async () => { used = true; try { await navigator.clipboard.writeText(FORMS[now].code); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select it'; } };
  tray.innerHTML = pack(FORMS[0]); tray.style.setProperty('--c', FORMS[0].c);
  // By itself: a form every three seconds, code and files in turn.
  const PLAY = [8, 1, 11, 2, 6, 4, 10, 0];
  timeline({ el, frame(t) { if (used || STILL || t < next) return; buy(PLAY[step++ % PLAY.length]); next = t + 3; } });
}
