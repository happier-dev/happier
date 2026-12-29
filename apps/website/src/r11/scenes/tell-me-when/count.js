// How a check counts, the same for every scene on this page: readings of complete periods, in their order. A period without a number is skipped:
// it doesn't count and doesn't start the count again. It tells once, and again only after a normal reading.
/** The periods in which you would have been told, and those past the limit that weren't enough. `null` is a period without a number. */
export function look(values, limit, { row = 1, more = false } = {}) {
  let run = 0, told = false; const tells = [], past = [];
  values.forEach((v, i) => {
    if (v === null) return;
    if (more ? v > limit : v < limit) { run += 1; past.push(i); if (run >= row && !told) { told = true; tells.push(i); } } else { run = 0; told = false; }
  });
  return { tells, past };
}
export const times = (n) => (n === 0 ? 'never' : n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

export const keys = (label, list, on = 0) => `<div class="tw-keys" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;
export const BELL = '<svg class="tw-bell" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17v-6a7 7 0 0 1 14 0v6l1.600 2H3.400z" fill="currentColor"/><path d="M9.800 21a2.300 2.300 0 0 0 4.400 0z" fill="currentColor"/></svg>';
