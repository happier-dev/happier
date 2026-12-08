// One phone, everywhere a phone appears on these pages: a device drawn in CSS (phone.css) around the app's real screen.
// Home (chapters.js, home.js), Why, Enterprise and the changelog (why-caps.js) all build their phones here, so the frame,
// the screen and the device chrome live once.
//
// Screens. Every phone stem has a screen-only image, `<frame>.screen-<dark|light>.webp` (1179 x 2556, an iPhone 15 or 16
// at 3x, real safe areas, rounded alpha), where <frame> is the stem without its `-phone` suffix (r8/lanes/phone-captures.md).
// The captures are the app only. The device chrome (Dynamic Island, status bar, home indicator) belongs to this frame, so
// nothing is drawn twice: the captures keep a 59 pt top inset and a 34 pt bottom inset for it.
/** A screen file's size in px; SCREEN_AR is its width over height. */
export const SCREEN_PX = [1179, 2556];
const SCREEN_AR = SCREEN_PX[0] / SCREEN_PX[1]; // a screen file
const BEZEL = 2.7;                           // titanium band plus black border, per side, in % of the device's width (phone.css)

/** The screen for a phone stem: which file and the crop of it (the whole screen). */
export function screenOf(stem) {
  return { file: `${stem.replace(/-phone$/, '')}.screen`, crop: [0, 0, 1, 1], ar: SCREEN_AR };
}
/** Width over height of the whole device for that screen, frame included. */
export function deviceAr(sc) {
  const inner = 100 - 2 * BEZEL; // screen width, % of the device's width
  const screenH = inner / sc.ar;
  return 100 / (screenH + 2 * BEZEL);
}
// Every device has the same shape, so layouts that size a phone by the height they have read it once, here.
if (typeof document !== 'undefined') document.documentElement.style.setProperty('--iph-ar', deviceAr({ ar: SCREEN_AR }).toFixed(4));

export const cropStyle = ([cx, cy, cw, ch], ar) => `--cx:${cx.toFixed(5)};--cy:${cy.toFixed(5)};--cw:${cw.toFixed(5)};--ch:${ch.toFixed(5)};--ar:${ar.toFixed(4)}`;

// iOS status bar, drawn like the island: time in the left ear, signal, Wi-Fi and battery in the right, in the screen's ink.
const STATUS = '<i class="iph__status" aria-hidden="true"><b class="iph__time">9:41</b><span class="iph__icons">'
  + '<svg class="iph__sig" viewBox="0 0 18 12"><rect x="0" y="7.4" width="3.2" height="4.1" rx="1"/><rect x="4.8" y="5.2" width="3.2" height="6.3" rx="1"/><rect x="9.6" y="2.9" width="3.2" height="8.6" rx="1"/><rect x="14.4" y=".5" width="3.2" height="11" rx="1"/></svg>'
  + '<svg class="iph__wifi" viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1.4 4.6a9.6 9.6 0 0 1 13.2 0"/><path d="M3.9 7.2a6 6 0 0 1 8.2 0"/><path d="M6.4 9.8a2.4 2.4 0 0 1 3.2 0"/></svg>'
  + '<svg class="iph__bat" viewBox="0 0 28 13"><rect x=".5" y=".5" width="24" height="12" rx="3.8" fill="none" stroke="currentColor" stroke-opacity=".38"/><rect x="2" y="2" width="21" height="9" rx="2.4"/><path d="M26 4.3v4.4c.9-.3 1.5-1.2 1.5-2.2s-.6-1.9-1.5-2.2z" fill-opacity=".45"/></svg>'
  + '</span></i>';

// Android status bar (Material): time on the left, Wi-Fi, signal and a vertical battery on the right, beside a punch-hole camera.
const ANDROID_STATUS = '<i class="iph__status" aria-hidden="true"><b class="iph__time">9:41</b><span class="iph__icons">'
  + '<svg class="iph__wifi" viewBox="0 0 24 24"><path d="M12 20.5 1.2 9.6a15.3 15.3 0 0 1 21.6 0z"/></svg>'
  + '<svg class="iph__sig" viewBox="0 0 24 24"><path d="M2.5 21.5h19v-19z"/></svg>'
  + '<svg class="iph__bat" viewBox="0 0 14 24"><path d="M4.5 1.5h5v2h2.2c.7 0 1.3.6 1.3 1.3v16.9c0 .7-.6 1.3-1.3 1.3H2.3c-.7 0-1.3-.6-1.3-1.3V4.8c0-.7.6-1.3 1.3-1.3h2.2z"/></svg>'
  + '</span></i>';

/**
 * The device around a screen's inner HTML (the consumer's own image element and crop).
 * `cls` adds variants: `iph--lock` is a Lock Screen (the big clock replaces the status-bar time). `os: 'android'` draws a
 * Pixel-class phone instead: flat aluminium band, a punch-hole camera, the Material status bar and a gesture bar.
 */
export const deviceHTML = (sc, inner, cls = '', { os = 'ios' } = {}) => os === 'android'
  ? `<div class="iph iph--android ${cls}" style="--dev-ar:${deviceAr(sc).toFixed(4)}"><div class="iph__body"><div class="iph__screen">${inner}${ANDROID_STATUS}<i class="iph__punch" aria-hidden="true"></i><i class="iph__home" aria-hidden="true"></i></div></div></div>`
  : `<div class="iph ${cls}" style="--dev-ar:${deviceAr(sc).toFixed(4)}"><div class="iph__body"><div class="iph__screen">${inner}${STATUS}<i class="iph__island" aria-hidden="true"></i><i class="iph__home" aria-hidden="true"></i></div></div></div>`;

/** A Pixel-class Android screen (1080 x 2424), for `deviceHTML(..., { os: 'android' })`. */
export const ANDROID_SCREEN = { ar: 1080 / 2424 };

// iPad Air 11-inch in landscape (phone.css `.ipd`): a 1180 x 820 pt screen inside an even 10.5 mm bezel, the front camera
// on the long top edge, the iPadOS status bar (time and date left, Wi-Fi and battery right) and the home indicator.
export const TABLET_SCREEN_AR = 1180 / 820;
const TABLET_STATUS = '<i class="ipd__status" aria-hidden="true"><b>9:41&nbsp;&nbsp;Wed Oct 14</b><span>'
  + '<svg class="ipd__wifi" viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1.4 4.6a9.6 9.6 0 0 1 13.2 0"/><path d="M3.9 7.2a6 6 0 0 1 8.2 0"/><path d="M6.4 9.8a2.4 2.4 0 0 1 3.2 0"/></svg>'
  + '<small>100%</small><svg class="ipd__bat" viewBox="0 0 28 13"><rect x=".5" y=".5" width="24" height="12" rx="3.8" fill="none" stroke="currentColor" stroke-opacity=".38"/><rect x="2" y="2" width="21" height="9" rx="2.4"/><path d="M26 4.3v4.4c.9-.3 1.5-1.2 1.5-2.2s-.6-1.9-1.5-2.2z" fill-opacity=".45"/></svg>'
  + '</span></i>';
/** The tablet around a screen's inner HTML; the screen keeps the capture's 24 pt top and 20 pt bottom insets for the chrome. */
export const tabletHTML = (inner, cls = '') => `<div class="ipd ${cls}"><div class="ipd__body"><i class="ipd__cam" aria-hidden="true"></i><div class="ipd__screen">${inner}${TABLET_STATUS}<i class="ipd__home" aria-hidden="true"></i></div></div></div>`;
