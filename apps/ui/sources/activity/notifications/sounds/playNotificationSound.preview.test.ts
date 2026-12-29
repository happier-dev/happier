import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';

// Select the web adapters that Metro uses on the App's web host.
vi.mock('./notificationSoundAudio', () => vi.importActual('./notificationSoundAudio.web'));
vi.mock('./notificationSoundRecords', () => vi.importActual('./notificationSoundRecords.web'));

import { playNotificationAudio } from './notificationSoundAudio.web';
import { notificationSoundRecords } from './notificationSoundRecords';
import { playNotificationSound } from './playNotificationSound';

class BrowserAudio {
    static started: BrowserAudio[] = [];
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    volume = 1;
    constructor(readonly src: string) {}
    async play() { BrowserAudio.started.push(this); }
    pause = vi.fn();
}

afterEach(() => {
    for (const audio of BrowserAudio.started) audio.onended?.();
    BrowserAudio.started = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it('replaces an active preview and keeps ordinary delivery from interrupting it', async () => {
    vi.stubGlobal('Audio', BrowserAudio);
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const first = { id: 'local/preview-first', volume: 1 };
    const second = { id: 'local/preview-second', volume: 1 };
    const accountScope = { serverId: 'preview-home', accountId: 'preview-account' };
    for (const cue of [first, second]) {
        await notificationSoundRecords.put({ ...cue, label: cue.id, durationSeconds: 1, kind: 'user', accountScope }, new ArrayBuffer(16));
    }
    const playing = playNotificationSound(first, 'preview');
    await vi.waitFor(() => expect(BrowserAudio.started.map(audio => audio.src)).toEqual(['blob:first']));
    const latest = playNotificationSound(second, 'preview');
    await vi.waitFor(() => expect(BrowserAudio.started.map(audio => audio.src)).toEqual(['blob:first', 'blob:second']));
    expect(BrowserAudio.started[0]?.pause).toHaveBeenCalledOnce();
    await expect(playing).resolves.toBe(false);
    await expect(playNotificationSound(first)).resolves.toBe(false);
    expect(objectUrl).toHaveBeenCalledTimes(2);
    BrowserAudio.started[1]?.onended?.();
    await expect(latest).resolves.toBe(true);
    expect(revoke.mock.calls).toEqual([['blob:first'], ['blob:second']]);
});

it('plays the URL Metro returns for a bundled WAV', async () => {
    vi.stubGlobal('Audio', BrowserAudio);
    const uri = '/assets/sounds/happier_chime.wav?platform=web';
    const playing = playNotificationAudio(uri, 0.4, new AbortController().signal);
    const audio = BrowserAudio.started[0];
    audio?.onended?.();
    await expect(playing).resolves.toBeUndefined();
    expect(audio).toMatchObject({ src: uri, volume: 0.4 });
});
