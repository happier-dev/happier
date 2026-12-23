// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

const { context, createPlayer } = vi.hoisted(() => ({
    context: vi.fn(),
    createPlayer: vi.fn(),
}));

// The hosted iframe obtains file snapshots from its parent and delegates
// terminal playback to the browser-based upstream player.
vi.mock('@happier-dev/plugin-sdk/ui/client', () => ({
    createPluginUiRenderContext: context,
    applyPluginUiThemeCssVariables: () => undefined,
}));
vi.mock('asciinema-player', () => ({ create: createPlayer }));

it('reloads a fresh file snapshot after the player rejects the first recording', async () => {
    const markup = readFileSync(resolve(import.meta.dirname, '../.happier-plugin/ui/hosted-web/player/index.html'), 'utf8');
    document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML;
    const recording = (text: string) => `{"version":2,"width":80,"height":24}\n${JSON.stringify([0.1, 'o', text])}\n`;
    const lifecycle = new AbortController();
    let revision = 'r1';
    const read = vi.fn(async (_request: { expectedRevision: string }) => ({
        status: 'ready', revision, content: { kind: 'utf8', text: recording(revision) },
    }));
    context.mockResolvedValue({
        surface: { target: { kind: 'session' }, colorScheme: 'dark', theme: {} },
        launchInput: { kind: 'workspaceFile', handle: 'recording.cast' },
        signal: lifecycle.signal,
        hostApi: {
            version: () => ({ methods: [] }),
            statOpenableContent: async () => ({ status: 'ready', revision, sizeBytes: recording(revision).length }),
            readOpenableContent: read,
        },
    });
    type PlayerListener = (event: { name?: string; message?: string }) => void;
    const listeners = [new Map<string, PlayerListener>(), new Map<string, PlayerListener>()];
    createPlayer.mockImplementation((_source, root: HTMLElement) => {
        const playerListeners = listeners[createPlayer.mock.calls.length - 1]!;
        const terminal = document.createElement('section');
        root.append(terminal);
        return { addEventListener: playerListeners.set.bind(playerListeners), dispose: () => terminal.remove() };
    });

    try {
        await import('../.happier-plugin/ui/hosted-web/player/entry.js');
        await vi.waitFor(() => expect(createPlayer).toHaveBeenCalledTimes(1));
        listeners[0]!.get('error')?.({ name: 'Error', message: 'invalid data' });
        const status = document.getElementById('status')!;
        const retry = document.querySelector<HTMLButtonElement>('#retry')!;
        expect(status.hidden).toBe(false);
        expect(status.textContent).toContain('Default');
        expect(document.getElementById('player')!.childElementCount).toBe(0);
        expect(retry.hidden || retry.disabled).toBe(false);

        revision = 'r2';
        retry.click();
        await vi.waitFor(() => expect(createPlayer).toHaveBeenCalledTimes(2));
        listeners[0]!.get('error')?.({ name: 'Error', message: 'late error from the first player' });
        expect(status.hidden).toBe(true);
        expect(document.getElementById('player')!.childElementCount).toBe(1);
        expect(read.mock.calls.map(([request]) => request)).toEqual([
            expect.objectContaining({ expectedRevision: 'r1' }),
            expect.objectContaining({ expectedRevision: 'r2' }),
        ]);
    } finally {
        lifecycle.abort();
    }
});
