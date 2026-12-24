import { onTestFinished, vi } from 'vitest';

/**
 * WebKit's rule for a copy whose text arrives late, measured in WebKit 27.2: about five seconds after the press
 * `writeText` and the legacy copy are refused, while a `write` that started in the press still takes its text.
 * Here the press ends when its handler first waits.
 */
export function installPressBoundClipboardBoundary() {
    let pressed = false;
    const copied: string[] = [];
    const refuse = () => { throw new DOMException('The press is over', 'NotAllowedError'); };
    const boundary = installBrowserClipboardBoundary(async text => { if (!pressed) refuse(); copied.push(text); });
    const itemDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
    class ClipboardItemPort {
        constructor(readonly content: Readonly<Record<string, Blob | Promise<Blob>>>) {}
    }
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: ClipboardItemPort });
    Object.assign(navigator.clipboard, { write: async (items: readonly ClipboardItemPort[]) => {
        if (!pressed) refuse();
        copied.push(await (await items[0]!.content['text/plain']!).text());
    } });
    onTestFinished(() => {
        if (itemDescriptor) Object.defineProperty(globalThis, 'ClipboardItem', itemDescriptor);
        else Reflect.deleteProperty(globalThis, 'ClipboardItem');
    });
    return {
        ...boundary, copied,
        press: <T>(handler: () => T): T => {
            pressed = true;
            try { return handler(); } finally { pressed = false; }
        },
    };
}

/** Browser clipboard ports only; keep the mounted clipboard and Action owners real. */
export function installBrowserClipboardBoundary(
    writeText: ((value: string) => Promise<void>) | undefined,
    legacyCopied?: boolean,
) {
    const textField = { value: '', select: vi.fn() };
    const execCommand = vi.fn(() => legacyCopied ?? false);
    const removeChild = vi.fn();
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const navigatorPort = typeof navigator === 'undefined' ? {} : navigator;
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigatorPort, 'clipboard');
    Object.defineProperty(navigatorPort, 'clipboard', { configurable: true, value: writeText ? { writeText } : undefined });
    if (!navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigatorPort });
    onTestFinished(() => {
        if (clipboardDescriptor) Object.defineProperty(navigatorPort, 'clipboard', clipboardDescriptor);
        else Reflect.deleteProperty(navigatorPort, 'clipboard');
        if (!navigatorDescriptor) Reflect.deleteProperty(globalThis, 'navigator');
    });
    // Most mounted surfaces only need the modern port. A document stub would
    // also opt unrelated theme/layout code into a browser lifecycle.
    if (legacyCopied !== undefined) {
        const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', { configurable: true, value: {
            createElement: vi.fn(() => textField),
            body: { appendChild: vi.fn(), removeChild },
            execCommand,
        } });
        onTestFinished(() => {
            if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
            else Reflect.deleteProperty(globalThis, 'document');
        });
    }
    return { textField, execCommand, removeChild };
}
