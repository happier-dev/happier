import { create } from 'asciinema-player';
import 'asciinema-player/dist/bundle/asciinema-player.css';
import './player.css';
import { applyPluginUiThemeCssVariables, createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { readRecording, recordingReference } from './recording.js';

async function mount(): Promise<void> {
    const status = document.getElementById('status');
    const root = document.getElementById('player');
    const retry = document.getElementById('retry');
    if (!status || !root || !(retry instanceof HTMLButtonElement)) return;
    const context = await createPluginUiRenderContext();
    document.documentElement.dataset.targetKind = context.surface.target.kind;
    const applyTheme = (surface: typeof context.surface) => {
        applyPluginUiThemeCssVariables(surface.theme, document.documentElement);
        document.documentElement.dataset.colorScheme = surface.colorScheme;
    };
    applyTheme(context.surface);
    if (context.hostApi.version().methods.includes('watchContext')) {
        void context.hostApi.watchContext(applyTheme, { signal: context.signal }).catch(() => undefined);
    }
    const ref = recordingReference(context.launchInput);
    if (!ref) { status.textContent = 'Open a .cast file and choose Asciinema to play it.'; return; }
    let player: ReturnType<typeof create> | undefined;
    context.signal.addEventListener('abort', () => player?.dispose(), { once: true });
    const load = async () => {
        retry.disabled = true;
        player?.dispose();
        player = undefined;
        status.hidden = false;
        status.textContent = 'Loading recording…';
        try {
            const result = await readRecording(context.hostApi, ref, context.signal);
            if (context.signal.aborted) return;
            if (result.status === 'ready') {
                player = create({ data: result.text, parser: 'asciicast' }, root, { preload: true, autoPlay: false, fit: 'width' });
                status.hidden = true;
            } else {
                const messages = {
                    invalid: 'This is not a valid asciicast v2 or v3 recording. Choose Default to inspect the file.',
                    tooLarge: 'This recording is larger than the viewer can read. Choose Default to inspect or download it.',
                    changed: 'The file changed while loading. Reload to read the current recording.',
                    unavailable: 'This recording is unavailable. Reload to try again.',
                    unsupported: 'Playback is unavailable here. Choose Default to see the file.',
                    cancelled: 'Loading was cancelled. Reload to try again.',
                };
                status.textContent = messages[result.status];
            }
        } catch {
            if (!context.signal.aborted) status.textContent = 'The recording could not be loaded. Reload or choose Default to see the file.';
        } finally {
            retry.hidden = false;
            retry.disabled = false;
        }
    };
    retry.addEventListener('click', () => { void load(); }, { signal: context.signal });
    await load();
}

if (typeof document !== 'undefined') {
    void mount().catch(() => {
        const status = document.getElementById('status');
        if (status) status.textContent = 'Playback is unavailable here. Choose Default to see the file.';
    });
}
