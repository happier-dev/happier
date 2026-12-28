// What Rye & Co. bakes, drawn once: one flat shape per product, in the order of shop.js. The paper bags, the counter, the cork board
// and the toaster on this page all use them.
const CUT = 'fill="none" stroke-linecap="round"';
/** Each fits 100 by 64 and stands on the bottom line; the baguette lies down. */
const SHAPES = [
  `<path d="M4 48C4 24 22 11 50 11s46 13 46 37c0 9-6 14-15 14H19C10 62 4 57 4 48z" fill="#8a4f28"/><path d="M12 38C17 26 31 20 50 20s33 6 38 18" ${CUT} stroke="#a96a3a" stroke-width="7"/><path d="M29 25l8 15M48 21l8 16M67 24l7 15" ${CUT} stroke="#eac592" stroke-width="5"/>`,
  `<path d="M8 44C8 21 25 7 50 7s42 14 42 37c0 12-9 18-20 18H28C17 62 8 56 8 44z" fill="#c07c38"/><path d="M17 34C22 22 34 15 50 15s28 7 33 19" ${CUT} stroke="#dba05a" stroke-width="8"/><path d="M50 14v30M33 30c11 6 23 6 34 0" ${CUT} stroke="#f7e6c8" stroke-width="5"/>`,
  `<rect x="0" y="38" width="100" height="24" rx="12" fill="#c98540"/><path d="M9 46h82" ${CUT} stroke="#e2a963" stroke-width="7"/><path d="M18 43l8 13M35 43l8 13M52 43l8 13M69 43l8 13" ${CUT} stroke="#f7dfb3" stroke-width="4.5"/>`,
  `<path d="M22 50c0-16 11-26 28-26s28 10 28 26c0 8-5 12-12 12H34c-7 0-12-4-12-12z" fill="#d9974e"/><path d="M31 41c4-6 10-9 19-9s15 3 19 9" ${CUT} stroke="#efbd7a" stroke-width="6"/><path d="M50 30v14" ${CUT} stroke="#fae9c8" stroke-width="4"/>`,
  `<circle cx="50" cy="36" r="27" fill="#b96f33"/><path d="M50 37c3-4 9 0 7 6-3 8-16 7-19-2-3-12 9-21 20-17 12 4 17 17 11 27" ${CUT} stroke="#f3d6a8" stroke-width="5"/>`,
  `<path d="M12 44c0-20 15-32 38-32s38 12 38 32c0 12-8 18-19 18H31c-11 0-19-6-19-18z" fill="#744526"/><path d="M22 36c5-10 15-15 28-15s23 5 28 15" ${CUT} stroke="#8f5a33" stroke-width="6"/><path d="M34 33h.1M46 42h.1M57 31h.1M67 43h.1M31 48h.1M54 52h.1" ${CUT} stroke="#e3bd8a" stroke-width="7"/>`,
  `<rect x="6" y="30" width="88" height="32" rx="13" fill="#cf9040"/><path d="M16 39h68" ${CUT} stroke="#ecbf72" stroke-width="8"/><path d="M26 42h.1M44 49h.1M62 41h.1M78 50h.1" ${CUT} stroke="#6b4a1f" stroke-width="7"/><path d="M34 51l5-4M53 40l5-4M69 52l5-4" ${CUT} stroke="#6f8f45" stroke-width="3.5"/>`,
];
/** One product as a group inside another drawing: its middle stands at x, its foot on y. */
export const loaf = (id, x, y, size = 1, turn = 0) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${size}) translate(-50 -62)">${SHAPES[id - 1]}</g>`;
/** One product as a picture of its own. */
export const bread = (id) => `<svg class="bread" viewBox="0 0 100 64" aria-hidden="true">${SHAPES[id - 1]}</svg>`;
