// What /use-cases/one-trusted-number proves a step with where no capture exists: a check whose number has stopped coming. The old one stays with its
// time beside it, and nothing calls it a zero (features/tell-me-when#no-news).
import { btn, group, notice, row } from '../engines/aui.js';

const DAYS = [41, 44, 39, 46, 43, 47, 42, 45];
const LABEL = 'Sign-ups a day: the line stops at Wednesday, 14:00, with 412 as the last number. Nothing has arrived since. It isn’t counted as a drop, and no agent was started.';

export default {
  'number/none': `<div class="aui aui--sheet" role="img" aria-label="${LABEL}"><div class="aui-body" aria-hidden="true">
    <div class="aui-sheet__h"><b>Sign-ups a day</b><small>Tell me below 300, two days in a row</small></div>
    <svg viewBox="0 0 400 92" width="100%" style="display:block"><path d="M0 70H400" stroke="#d98a2b" stroke-width="2" stroke-dasharray="6 6"/><path d="M${DAYS.map((v, i) => `${8 + i * 34} ${110 - v * 1.9}`).join('L')}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><circle cx="246" cy="24.500" r="5" fill="currentColor"/><path d="M262 24.500H396" stroke="currentColor" stroke-width="2.500" stroke-dasharray="2 9" stroke-linecap="round" opacity=".45"/></svg>
    ${group({ rows: [row({ g: 'clock', title: '412', sub: 'The last number, Wednesday, 14:00' })] })}
    ${notice({ title: 'Nothing has arrived since', text: 'That isn’t a drop, so nobody was woken.', acts: btn('Look at the source') })}</div></div>`,
};
