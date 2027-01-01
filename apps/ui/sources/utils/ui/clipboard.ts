import * as Clipboard from 'expo-clipboard';
import { Platform } from 'react-native';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ClipboardWriteInput } from '@happier-dev/protocol/actions/clipboardActionFamily';

export type ClipboardStringInput = Readonly<ClipboardWriteInput>;

export const CANCELLED_CLIPBOARD_WRITE = { ok: false, errorCode: 'cancelled', error: 'cancelled' } as const satisfies ActionExecuteResult;

const CLIPBOARD_UNAVAILABLE = { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' } as const satisfies ActionExecuteResult;
const CLIPBOARD_COPIED = { ok: true, result: { status: 'copied' } } as const satisfies ActionExecuteResult;

export function isClipboardWriteCopied(result: ActionExecuteResult): boolean {
    return result.ok && typeof result.result === 'object' && result.result !== null
        && 'status' in result.result && result.result.status === 'copied';
}

/** Raw host-facing read: `null` distinguishes a failed platform read from an empty clipboard. */
export async function getClipboardStringSafe(): Promise<string | null> {
    try {
        return await Clipboard.getStringAsync();
    } catch {
        return null;
    }
}

export async function getClipboardStringTrimmedSafe(): Promise<string> {
    return (await getClipboardStringSafe())?.trim() ?? '';
}

export async function setClipboardStringSafe(value: string | ClipboardStringInput): Promise<boolean> {
    try {
        const { text, html } = typeof value === 'string' ? { text: value } : value;
        const copied = await (html === undefined ? setPlainClipboardString(text) : setRichClipboardString(text, html));
        if (!copied) console.warn('Clipboard write was refused by the platform.');
        return copied;
    } catch {
        console.warn('Clipboard write failed.');
        return false;
    }
}

function setPlainClipboardString(text: string): Promise<boolean> {
    return Platform.OS === 'web' ? setClipboardStringOnWeb(text) : Clipboard.setStringAsync(text);
}

async function setRichClipboardString(text: string, html: string): Promise<boolean> {
    if (Platform.OS !== 'web') return Clipboard.setStringAsync(html, { inputFormat: Clipboard.StringFormat.HTML });
    // Both representations go in one item. A refused rich copy leaves the clipboard intact.
    await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
    })]);
    return true;
}

async function setClipboardStringOnWeb(value: string): Promise<boolean> {
    try {
        // Invoke before any await to preserve WebKit's user-gesture requirement.
        await navigator.clipboard.writeText(value);
        return true;
    } catch {
        // Preserve Expo's legacy fallback, but honor execCommand's actual result:
        // Expo Clipboard 55.0.11 returns true even when this write is refused.
        const textField = document.createElement('textarea');
        textField.value = value;
        document.body.appendChild(textField);
        try {
            textField.select();
            return document.execCommand('copy');
        } finally {
            document.body.removeChild(textField);
        }
    }
}

/**
 * UI copies share native Action admission. Web is the platform exception: WebKit requires
 * writes in the click/touch call stack, which async Action loading/admission cannot retain.
 * Keep that write here, before any await; never pre-copy ahead of native admission.
 * https://webkit.org/blog/10855/async-clipboard-api/#security-and-privacy
 */
export async function writeClipboardStringFromUi(value: string | ClipboardStringInput, execute: (
    actionId: 'clipboard.write', input: ClipboardStringInput,
) => Promise<ActionExecuteResult>): Promise<ActionExecuteResult> {
    if (Platform.OS !== 'web') return execute('clipboard.write', typeof value === 'string' ? { text: value } : value);
    return writeClipboardStringSafeResult(value);
}

export { writeClipboardStringSafeResult as writeWebClipboardStringFromUi };

export async function writeClipboardStringSafeResult(value: string | ClipboardStringInput): Promise<ActionExecuteResult> {
    return await setClipboardStringSafe(value)
        ? CLIPBOARD_COPIED
        : CLIPBOARD_UNAVAILABLE;
}

/**
 * Whether a page may offer to copy a picture. An address without https and an older browser have no clipboard for one.
 * Native copies go through the `clipboard.write` Action, which carries text only, so a page doesn't get one there.
 */
export function canCopyImageFromUi(): boolean {
    return Platform.OS === 'web' && typeof ClipboardItem !== 'undefined'
        && typeof globalThis.navigator?.clipboard?.write === 'function';
}

/** A PNG (standard base64, no data-URI prefix) onto the system clipboard; false when the platform refuses. */
export async function setClipboardImageSafe(base64Png: string): Promise<boolean> {
    try {
        await Clipboard.setImageAsync(base64Png);
        return true;
    } catch {
        return false;
    }
}

/** Start WebKit's clipboard promise in the UI gesture; only an admitted Action supplies its Blob. */
export function beginClipboardWriteFromUi(mimeType: 'image/png' | 'text/plain'): Readonly<{
    write: (content: Blob) => Promise<boolean>;
    refuse: () => Promise<void>;
}> {
    let supply: (content: Blob) => void = () => {};
    let refuse: () => void = () => {};
    const content = new Promise<Blob>((resolve, reject) => { supply = resolve; refuse = () => reject(new Error('clipboard_refused')); });
    // An unavailable clipboard has no ClipboardItem consumer for this promise.
    void content.catch(() => {});
    let copied: Promise<boolean>;
    try {
        copied = navigator.clipboard.write([new ClipboardItem({ [mimeType]: content })]).then(() => true, () => false);
    } catch { copied = Promise.resolve(false); }
    return {
        write: blob => { supply(blob); return copied; },
        refuse: async () => { refuse(); await copied; },
    };
}

/**
 * A text that arrives after the press: WebKit refuses `writeText` once the press is about five seconds old, but
 * takes the promise of a write that started in it. Null where the platform has no such write; copy normally then.
 */
export function reserveClipboardTextFromUi(): Readonly<{
    write: (text: string) => Promise<boolean>;
    refuse: () => Promise<void>;
}> | null {
    if (Platform.OS !== 'web' || typeof ClipboardItem === 'undefined'
        || typeof globalThis.navigator?.clipboard?.write !== 'function') return null;
    const pending = beginClipboardWriteFromUi('text/plain');
    return { write: text => pending.write(new Blob([text], { type: 'text/plain' })), refuse: pending.refuse };
}

/** Begin the web write during the gesture while the source Action resolves the text. */
export async function writeResolvedClipboardTextFromUi(
    resolveText: () => Promise<string | undefined>,
    writeText: (text: string) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteResult> {
    const pending = reserveClipboardTextFromUi();
    try {
        const text = await resolveText();
        if (!text) return CLIPBOARD_UNAVAILABLE;
        if (!pending) return await writeText(text);
        return await pending.write(text) ? CLIPBOARD_COPIED : CLIPBOARD_UNAVAILABLE;
    } finally {
        await pending?.refuse();
    }
}
