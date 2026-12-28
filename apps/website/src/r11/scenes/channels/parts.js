// What the Channels scenes share: the five chat apps as you know them from your dock, faces, and a row of things to press.
import { logo } from '../markup.js';
import { PEOPLE, person, somebody } from '../teams/people.js';

const SLACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#e01e5a" d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522z"/><path fill="#36c5f0" d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521z"/><path fill="#2eb67d" d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522z"/><path fill="#ecb22e" d="M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523z"/></svg>';
const TELEGRAM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" d="M5.4 11.9l12.2-4.7c.6-.2 1 .1.9.8l-2.1 9.8c-.1.7-.6.8-1.1.5l-3.1-2.3-1.5 1.4c-.2.2-.3.3-.6.3l.2-3.1 5.7-5.1c.2-.2 0-.3-.4-.1l-7 4.4-3-.9c-.7-.2-.7-.7-.2-1z"/></svg>';
const MAIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13.4" rx="2" fill="#fff"/><path d="M4 7l8 6.4L20 7" fill="none" stroke="#e5484d" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const APPS = { slack: 'Slack', discord: 'Discord', telegram: 'Telegram', email: 'Email', github: 'GitHub' };
/** An app's icon on its own tile, the way it sits in your dock. */
export const app = (id) => `<i class="capp capp--${id}">${{ slack: SLACK, telegram: TELEGRAM, email: MAIL }[id] || logo(id)}</i>`;

/** People who write from outside: teammates from the Teams page, and three who only appear here. */
const OUT = { mara: { ...somebody(9), name: 'Mara' }, rin: { name: 'Rin', hair: 'bob', tint: 4, skin: 0, cloth: '#3e8d8d' }, omar: { name: 'Omar', hair: 'bald', tint: 1, skin: 2, cloth: '#4f7fae', extra: 'glasses' } };
export const who = (id) => OUT[id] || PEOPLE[id];
export const avatar = (id) => `<i class="cav" style="--c:${who(id).cloth}">${person(who(id))}</i>`;
/** The bot these apps know as Happier. */
export const HAPPIER = '<i class="cav cav--h"><img src="/r11/assets/logo-light.png" alt="" width="20" height="20" decoding="async"></i>';

/** One quiet row of things to press; the pressed one is what the scene shows. */
export const keys = (label, list, on = 0) => `<div class="c-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
