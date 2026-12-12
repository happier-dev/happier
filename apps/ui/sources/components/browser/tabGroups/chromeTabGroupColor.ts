import type { BrowserBridgeTabGroupColorV1 } from '@happier-dev/protocol/actions/browserBridgeActions';

/**
 * Chrome's own tab group colours, so a group's swatch in Happier is the one on its tab strip. They are Chrome's
 * identity, not Happier's accents, and match the extension popup (`apps/browser-extension/popup.css`, `--g-*`).
 */
const LIGHT: Readonly<Record<BrowserBridgeTabGroupColorV1, string>> = {
    grey: '#5F6368', blue: '#0B57D0', red: '#D93025', yellow: '#C77700', green: '#188038',
    pink: '#C2185B', purple: '#8430CE', cyan: '#007B83', orange: '#B3581B',
};
const DARK: Readonly<Record<BrowserBridgeTabGroupColorV1, string>> = {
    grey: '#9AA0A6', blue: '#7CACF8', red: '#EE6E6C', yellow: '#F1C96A', green: '#66DC7E',
    pink: '#F28BB2', purple: '#C0A7FF', cyan: '#78D9EC', orange: '#EEA06A',
};

export function chromeTabGroupColor(color: BrowserBridgeTabGroupColorV1 | undefined, dark: boolean): string {
    return (dark ? DARK : LIGHT)[color ?? 'grey'];
}
