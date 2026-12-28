// What the Telemetry scenes share: one row of things to press, and one line that says what is going on and keeps its room.
import { reserveHTML } from '../../engines/reserve.js';

export const keys = (label, list, on = 0) => `<div class="tl-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
/** `all` is every sentence the line may say, so nothing below it moves. */
export const line = (says, all = [says]) => `<p class="tl-line ed-reserve"><span aria-live="polite">${says}</span>${reserveHTML(all)}</p>`;
/** Write the line only when it changed. */
export const teller = (el) => { const node = el.querySelector('.tl-line > span'); let was = node.innerHTML; return (html) => { if (html !== was) { was = html; node.innerHTML = html; } }; };
