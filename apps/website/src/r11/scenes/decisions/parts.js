// What the Decisions scenes share: the three questions of the Checkout redesign crew on a Monday morning (the same ones as in the page's
// screenshots), the robots that ask them, and one row of things to press.
export { robot, COAT } from '../always-on/parts.js';

export const ASKS = [
  { who: 'Builder 2', mark: 'claude', holds: 'Holds the cart migration', q: 'What happens to a saved cart when someone signs out on a shared device?', a: ['Clear it', 'Keep it for 7 days'], pick: 0, after: 'Finishing a step first' },
  { who: 'Designer', mark: 'claude', holds: 'Holds the payment form', q: 'Stripe’s gift card field, or our own?', a: ['Stripe’s field', 'Our own'], pick: 0 },
  { who: 'QA 3', mark: 'codex', holds: 'Went ahead, 6 checks rest on it', q: 'Which currency should gift card balances show in?', a: ['The cart’s', 'The card’s own'], pick: 0 },
];
export const keys = (label, list, on = 0) => `<div class="dc-keys" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
