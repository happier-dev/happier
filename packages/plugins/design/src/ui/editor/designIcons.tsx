/**
 * The editor's glyphs: Happier's 24-unit line icons (1.6 stroke, round joins), drawn in `currentColor` so they take
 * the ink role of wherever they sit. A hosted frame cannot reach the app's icon component, so the paths used by the
 * Design surfaces live here once.
 */
const PATHS = {
  select: '<path d="M6 3.5 18.5 11l-5.6 1.6-2.4 5.4L6 3.5Z"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14c0 3.6-2.4 7-6.5 7-2.7 0-4.2-1.4-5.6-3.5L3.6 15a1.5 1.5 0 0 1 2.4-1.8L8 15.5"/>',
  frame: '<path d="M8 3.5v17M16 3.5v17M3.5 8h17M3.5 16h17"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  textLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  textCenter: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  textRight: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  textJustify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
  draw: '<path d="M4 20l1-4L16 5l3 3L8 19l-4 1Z"/>',
  comment:
    '<path d="M12 20.5c-4.7 0-8.5-3.6-8.5-8s3.8-8 8.5-8 8.5 3.6 8.5 8c0 1.9-.7 3.6-1.8 5l.8 3-3.3-1.1c-1.2.7-2.7 1.1-4.2 1.1Z"/>',
  component:
    '<path d="m12 3 3.2 3.2L12 9.4 8.8 6.2 12 3ZM12 14.6l3.2 3.2L12 21l-3.2-3.2 3.2-3.2ZM6.2 8.8 9.4 12l-3.2 3.2L3 12l3.2-3.2ZM17.8 8.8 21 12l-3.2 3.2-3.2-3.2 3.2-3.2Z"/>',
  autoV: '<path d="M12 4v16M8 16l4 4 4-4"/>',
  autoH: '<path d="M4 12h16M16 8l4 4-4 4"/>',
  image:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5"/>',
  vector:
    '<path d="M4 20 20 4"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>',
  box: '<rect x="4.5" y="4.5" width="15" height="15" rx="2"/>',
  group: '<rect x="3" y="3" width="18" height="18" rx="2" stroke-dasharray="3 3"/><rect x="7" y="7" width="6" height="6" rx="1"/><path d="M13 11h4v6h-6v-4"/>',
  ungroup: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/><path d="M15 4h5v5M9 20H4v-5"/>',
  mask: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 13h16M4 16.5h16" stroke-dasharray="2 2"/>',
  unmask: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 13h16M4 16.5h16" stroke-dasharray="2 2"/><path d="m3 21 18-18"/>',
  pages:
    '<path d="M14 3.5H8A1.5 1.5 0 0 0 6.5 5v14A1.5 1.5 0 0 0 8 20.5h9a1.5 1.5 0 0 0 1.5-1.5V8L14 3.5Z"/><path d="M14 3.5V8h4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  /** React (☺+): the app's smiley with a plus, the one reaction control in message and comment rows. */
  react: '<path d="M20.4 12.6A8.5 8.5 0 1 1 13.2 3.6"/><path d="M8.5 14.2c1.9 2 5.1 2 7 0"/><path d="M9 9.8h.01M14.5 9.8h.01"/><path d="M19 2.8v5M16.5 5.3h5"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  chevR: '<path d="m9 6 6 6-6 6"/>',
  chevD: '<path d="m6 9 6 6 6-6"/>',
  chevUD: '<path d="m8 9 4-4 4 4M8 15l4 4 4-4"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  /** The app's own eye and note, for what stands beside words rather than on a tool. */
  look: '<path d="M2 8s4.477-5 10-5 10 5 10 5"/><path d="M21.544 13.045c.304.426.456.64.456.955s-.152.529-.456.955C20.178 16.871 16.689 21 12 21s-8.178-4.129-9.544-6.045C2.152 14.529 2 14.315 2 14s.152-.529.456-.955C3.822 11.129 7.311 7 12 7s8.178 4.129 9.544 6.045Z"/><circle cx="12" cy="14" r="3"/>',
  /** A comment said about a built picture, with its tail where the pin on the picture has it. */
  said: '<path d="M12 4a8 8 0 0 1 0 16H5l1.3-2.6A8 8 0 0 1 12 4Z"/>',
  note: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8.2h.01"/>',
  sidebar:
    '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9.5 5v14"/>',
  inspector:
    '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M14.5 5v14"/>',
  unpin:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15"/><path d="M13 12h5M15.5 9.5 18 12l-2.5 2.5"/>',
  pin: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9 4.5v15"/><path d="M18 12h-5M15.5 9.5 13 12l2.5 2.5"/>',
  unpinR:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M15 4.5v15"/><path d="M11 12H6M8.5 9.5 6 12l2.5 2.5"/>',
  pinR: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M15 4.5v15"/><path d="M6 12h5M8.5 9.5 11 12l-2.5 2.5"/>',
  grip: '<circle cx="9" cy="7" r=".9"/><circle cx="15" cy="7" r=".9"/><circle cx="9" cy="12" r=".9"/><circle cx="15" cy="12" r=".9"/><circle cx="9" cy="17" r=".9"/><circle cx="15" cy="17" r=".9"/>',
  resize: '<path d="M19 11 11 19M19 15.5 15.5 19"/>',
  share:
    '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  viewport:
    '<rect x="3" y="5" width="12.5" height="10" rx="1.5"/><rect x="16.5" y="8" width="5" height="11" rx="1.2"/><path d="M7 19h5"/>',
  desktop:
    '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  phone:
    '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  gap: '<path d="M4 5v14M20 5v14"/><rect x="9" y="8" width="6" height="8" rx="1"/>',
  padding:
    '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>',
  corner: '<path d="M5 19v-7a7 7 0 0 1 7-7h7"/>',
  shadow:
    '<rect x="4" y="4" width="12" height="12" rx="2"/><path d="M20 8v10a2 2 0 0 1-2 2H8"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  more: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
  swap: '<path d="M7 4 3 8l4 4M3 8h15M17 12l4 4-4 4M21 16H6"/>',
  unlink: '<path d="M10 14a3.5 3.5 0 0 0 5 .3l3-3a3.5 3.5 0 0 0-5-5M14 10a3.5 3.5 0 0 0-5-.3l-3 3a3.5 3.5 0 0 0 5 5M4 4l16 16"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10Z"/>',
  zoomIn:
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  /** A comparison: the two drawings beside each other, or one drawing under a divider. */
  split: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 5v14"/>',
  slider: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M12 3v18"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  mix: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
  sparkle: '<path d="M12 3.5 13.8 10.2 20.5 12l-6.7 1.8L12 20.5l-1.8-6.7L3.5 12l6.7-1.8L12 3.5Z"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.9-.7-1.3-.7-2.2 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/>',
  layers: '<path d="m12 4 8.5 4.5L12 13 3.5 8.5 12 4Z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/>',
  list: '<rect x="4" y="5" width="4" height="4" rx="1"/><rect x="4" y="15" width="4" height="4" rx="1"/><path d="M11 7h9M11 17h9"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  restore: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  regenerate: '<path d="M20 12a8 8 0 1 1-2.4-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  implement: '<path d="m14 6 4 4M3 21l9-9M12.5 4.5l7 7-3 3-7-7 3-3Z"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v4.5M12 16h.01"/>',
  folder: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.3H19A1.5 1.5 0 0 1 20.5 9.3v7.7a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17V7Z"/>',
  repo: '<path d="M6 3.5h11a1.5 1.5 0 0 1 1.5 1.5v14.5H7.5A2 2 0 0 1 5.5 17.5V4A.5.5 0 0 1 6 3.5Z"/><path d="M5.5 17.5a2 2 0 0 1 2-2h11"/><path d="M9 7.5h6"/>',
  bolt: '<path d="M13 3.5 5.5 13.5H12l-1 7 7.5-10H12l1-7Z"/>',
  rocket: '<path d="M9.5 14.5 7 12c1.6-4.6 5-8 12.5-8 0 7.5-3.4 10.9-8 12.5Z"/><path d="M7.6 11H4.5l3-3.4h2.6M13 16.4v3.1l3.4-3v-2.6M7 16.5c-1.6.4-2.2 1.9-2.3 3.3 1.4 0 2.9-.6 3.3-2.3"/><circle cx="14.5" cy="9.5" r="1.2"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5Z"/>',
  registry: '<rect x="3.5" y="4" width="7" height="7" rx="1.6"/><rect x="13.5" y="4" width="7" height="7" rx="1.6"/><rect x="3.5" y="13" width="7" height="7" rx="1.6"/><path d="M17 13.5v6M14 16.5h6"/>',
  drop: '<path d="M12 3.5v10M8 9.5l4 4 4-4"/><path d="M4 14.5v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  laptop: '<rect x="4.5" y="5" width="15" height="10.5" rx="1.5"/><path d="M2.5 18.5h19"/>',
  warn: '<path d="M12 4 21 19.5H3L12 4Z"/><path d="M12 10v4M12 17h.01"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><path d="M15 5.8a3 3 0 0 1 0 5.4M17 14.7c1.6.6 2.8 2 3.4 4.3"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6l-7-3Z"/><rect x="9" y="10.5" width="6" height="5" rx="1"/><path d="M10.2 10.5V9a1.8 1.8 0 0 1 3.6 0v1.5"/>',
  books: '<path d="M4.5 4.5h3v15h-3zM9.5 4.5h3v15h-3z"/><path d="m14.5 5.5 2.9-.8 3.6 14-2.9.8z"/>',
  file: '<path d="M14 3.5H7.5A1.5 1.5 0 0 0 6 5v14a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 18 19V7.5L14 3.5Z"/><path d="M14 3.5v4h4"/>',
  clip: '<path d="m20 11.5-7.8 7.8a5 5 0 0 1-7-7L13 4.5a3.3 3.3 0 0 1 4.7 4.7l-7.6 7.6a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
  markdown: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M6.5 15v-6l2.5 3 2.5-3v6M15.5 9v6M13.5 13l2 2 2-2"/>',
  css: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/><path d="M10 12.5 8.5 14l1.5 1.5M14 12.5l1.5 1.5-1.5 1.5"/>',
  wand: '<path d="m4 20 11-11M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M18 3.5v1.5M17.25 4.25h1.5"/><path d="m13 7 4 4"/>',
  pen: '<path d="m4 20 1-4L16 5l3 3L8 19l-4 1Z"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  unlock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 7.6-1.7"/>',
  /** Explore: another direction for the same brief. */
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  /** Select parts: the dashed outline a picked part gets. */
  parts: '<rect x="5" y="5" width="14" height="14" rx="2.5" stroke-dasharray="3 2.4"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5M12 8v4.5l3 1.8"/>',
  checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="m8.4 12.3 2.5 2.5 4.8-5.2"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
  // Keep improving: a rising loop.
  improve: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.8 4.2v3.6h-3.6"/><path d="M12 15.5v-6M9.4 11.9 12 9.3l2.6 2.6"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  circle: '<circle cx="12" cy="12" r="7.5"/>',
  button: '<rect x="3.5" y="7.5" width="17" height="9" rx="4.5"/><path d="M9 12h6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  trash: '<path d="M4.5 7h15M10 4h4M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10 11v6M14 11v6"/>',
  external: '<path d="M14 4h6v6M20 4l-8.5 8.5M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  swatch: '<path d="M4 17.5V5a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 11 5v12.5a3.5 3.5 0 0 1-7 0Z"/><path d="m11 8.5 3.4-3.4a1.5 1.5 0 0 1 2.1 0l2.8 2.8a1.5 1.5 0 0 1 0 2.1L11.5 17.8"/><path d="M7.5 17.5h.01"/>',
  // Effects (Inspector v2): inner shadow, blur, filters, grading, progressive blur, text effects, rotate and flip.
  innerShadow: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M7.5 16.5V9.5a2 2 0 0 1 2-2h7"/>',
  blur: '<circle cx="12" cy="12" r="8" stroke-dasharray="2 2.6"/><circle cx="12" cy="12" r="3.5"/>',
  filters: '<circle cx="9" cy="10" r="5.5"/><circle cx="15" cy="10" r="5.5"/><circle cx="12" cy="15" r="5.5"/>',
  grade: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" opacity=".35"/><path d="M12 4v16"/>',
  progressiveBlur: '<path d="M4 6h16"/><path d="M4 10h16" opacity=".75"/><path d="M4 14h16" stroke-dasharray="3 2" opacity=".55"/><path d="M4 18h16" stroke-dasharray="1.5 2.5" opacity=".35"/>',
  clipShape: '<path d="M6 3.5v13a1.5 1.5 0 0 0 1.5 1.5h13"/><path d="M3.5 6h13A1.5 1.5 0 0 1 18 7.5v13"/>',
  textOutline: '<path d="M6 19 11 5h2l5 14M8.2 13.5h7.6" stroke-width="1.4"/><path d="M4 19.5h16" stroke-dasharray="1.5 2"/>',
  textShadow: '<path d="M5 18 10 5h1.5l5 13M7 13h7"/><path d="M9.5 19.5h10M12.5 15.5h6" opacity=".45"/>',
  gradient: '<rect x="3.5" y="5" width="17" height="14" rx="2.2"/><path d="M8 5v14M12.5 5v14M17 5v14" stroke-dasharray="1.5 2"/>',
  rotate: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4v4.5H15"/>',
  flipH: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7 4 17h5zM15 7l5 10h-5z"/>',
  flipV: '<path d="M3 12h18" stroke-dasharray="2 2"/><path d="M7 9 17 4v5zM7 15l10 5v-5z"/>',
  blend: '<circle cx="9.5" cy="12" r="6"/><circle cx="14.5" cy="12" r="6"/>',
  dash: '<path d="M4 12h3M10.5 12h3M17 12h3"/>',
  info: '<circle cx="12" cy="12" r="8.25"/><path d="M12 11v5M12 8h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4l2 2"/>',
  focus: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="12" r="2.2"/>',
  line: '<path d="M5 19 19 5"/>',
  arrowShape: '<path d="M5 19 19 5M10 5h9v9"/>',
  star: '<path d="m12 3.8 2.5 5.1 5.6.8-4 4 .9 5.6-5-2.6-5 2.6.9-5.6-4-4 5.6-.8L12 3.8Z"/>',
  badge: '<path d="M12 3.2 14.3 5l2.9-.3.8 2.8 2.5 1.5-1 2.7 1 2.7-2.5 1.5-.8 2.8-2.9-.3L12 20.8 9.7 19l-2.9.3-.8-2.8-2.5-1.5 1-2.7-1-2.7L6 8.1l.8-2.8 2.9.3L12 3.2Z"/>',
  template: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.2"/><path d="M3.5 9h17M9 9v11.5"/>',
  shapes: '<circle cx="8" cy="8" r="4.5"/><path d="M14 13.5h6.5V20H14z"/><path d="m6.5 14 3.5 6H3z"/><path d="M15.5 3.5 20 8"/>',
  illustration: '<path d="M4 18.5c2.5-5 5-7.5 8-7.5s5.5 2.5 8 7.5"/><circle cx="15.5" cy="6.5" r="2.5"/><path d="M3.5 20.5h17"/>',
  texture: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.2"/><path d="M3.8 11.5 11.5 3.8M3.8 18.5 18.5 3.8M7.5 20.2 20.2 7.5M14.5 20.2l5.7-5.7"/>',
  upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 14v5h14v-5"/>',
  alignLeft: '<path d="M4.5 3.5v17"/><rect x="7.5" y="6" width="11" height="4" rx="1"/><rect x="7.5" y="14" width="7" height="4" rx="1"/>',
  alignCenter: '<path d="M12 3.5v17"/><rect x="5.5" y="6" width="13" height="4" rx="1"/><rect x="7.5" y="14" width="9" height="4" rx="1"/>',
  alignRight: '<path d="M19.5 3.5v17"/><rect x="5.5" y="6" width="11" height="4" rx="1"/><rect x="9.5" y="14" width="7" height="4" rx="1"/>',
  alignTop: '<path d="M3.5 4.5h17"/><rect x="6" y="7.5" width="4" height="11" rx="1"/><rect x="14" y="7.5" width="4" height="7" rx="1"/>',
  alignMiddle: '<path d="M3.5 12h17"/><rect x="6" y="5.5" width="4" height="13" rx="1"/><rect x="14" y="7.5" width="4" height="9" rx="1"/>',
  alignBottom: '<path d="M3.5 19.5h17"/><rect x="6" y="5.5" width="4" height="11" rx="1"/><rect x="14" y="9.5" width="4" height="7" rx="1"/>',
  distributeH: '<path d="M3.5 4v16M20.5 4v16"/><rect x="9.5" y="7" width="5" height="10" rx="1"/>',
  distributeV: '<path d="M4 3.5h16M4 20.5h16"/><rect x="7" y="9.5" width="10" height="5" rx="1"/>',
} as const;

export type DesignIconName = keyof typeof PATHS;

/** The same icon as markup, for overlays the editor paints outside React (comment pins). */
export function designIconMarkup(name: DesignIconName, size: number): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
}

export function DesignIcon({
  name,
  size = 16,
  className,
}: {
  name: DesignIconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      // Static, editor-owned path data (never Work content).
      dangerouslySetInnerHTML={{ __html: PATHS[name] }}
    />
  );
}
