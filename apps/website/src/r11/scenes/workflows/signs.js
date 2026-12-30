// The small line signs of this page: one for every kind of step and every way to hold steps together. Pure markup.
const P = {
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.6V12l2.9 1.9"/>', command: '<path d="M5 7.5l4.5 4.5L5 16.5M12.5 17H19"/>', code: '<path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5"/>',
  agent: '<path d="M12 4v16M4 12h16M6.4 6.4l11.2 11.2M17.6 6.4L6.4 17.6"/>', action: '<path d="M13 3.5L5.5 13.5h6l-.8 7 7.8-10.4h-6.2z"/>', live: '<path d="M12 19.5V5.5M6 11.3l6-6 6 6"/>',
  you: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.5-4 3.3-6 7-6s6.5 2 7 6"/>', flow: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M8 9h8M8 12h8M8 15h5"/>', task: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.3 12.3l2.7 2.7 5-5.6"/>',
  say: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z"/>', hook: '<circle cx="6.5" cy="16.5" r="2.5"/><circle cx="17.5" cy="16.5" r="2.5"/><circle cx="12" cy="6.5" r="2.5"/><path d="M11 9l-3.2 5.2M13 9l3.3 5.2M9 16.5h6"/>',
  finish: '<path d="M6 21V4M6 5h11l-2.5 3.7L17 12.5H6"/>', fork: '<path d="M12 3.5V9M12 9c0 4-6 3.5-6 8v3.5M12 9c0 4 6 3.5 6 8v3.5"/>', lanes: '<path d="M5 4v16M12 4v16M19 4v16"/>', again: '<path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4M19.5 3.5v4.3h-4.3"/>',
  sweep: '<path d="M12 3.5v9M7.5 12.5h9l1.5 8H6zM10 20.5v-3.5M14 20.5v-3.5"/>', shield: '<path d="M12 3.5l7 2.7v5.3c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6.2z"/>', only: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>', hold: '<path d="M9 5v14M15 5v14"/>', pulse: '<path d="M3 12.5h4l2.5-6.5 4.5 12 2.5-5.5h4.5"/>',
};
export const sign = (name) => `<svg class="sg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name]}</svg>`;
