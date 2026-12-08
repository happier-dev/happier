import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { createXtermFindEngine, type XtermFindColors } from './findEngine';

export function loadXtermSearchAddon(term: Terminal, colors: XtermFindColors) {
    const addon = new SearchAddon();
    term.loadAddon(addon);
    return createXtermFindEngine(term, addon, colors);
}

export function createXtermFitAddon(): FitAddon {
    return new FitAddon();
}

export function loadXtermWebLinksAddon(
    term: Terminal,
    onLink: (url: string) => void,
): void {
    term.loadAddon(new WebLinksAddon((event, uri) => {
        event.preventDefault();
        event.stopPropagation();
        onLink(uri);
    }));
}

export type XtermWebglAttachment = Readonly<{
    dispose: () => void;
}>;

export function tryLoadXtermWebglAddon(term: Terminal): XtermWebglAttachment | null {
    try {
        const addon = new WebglAddon();
        let disposed = false;
        let contextLossDisposable: { dispose: () => void } | null = null;
        const dispose = () => {
            if (disposed) return;
            disposed = true;
            try {
                contextLossDisposable?.dispose();
            } catch {
                // ignore
            }
            contextLossDisposable = null;
            try {
                addon.dispose();
            } catch {
                // ignore
            }
        };
        if (typeof addon.onContextLoss === 'function') {
            contextLossDisposable = addon.onContextLoss(() => {
                dispose();
            });
        }
        term.loadAddon(addon);
        return { dispose };
    } catch {
        return null;
    }
}
