import type { MountedVoiceVisualTurn, VoiceMediaInput, VoiceVisualFeatureHost } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { describe, expect, it, vi } from 'vitest';
import { prepareMountedVoiceVisualTurn } from './multimodalClient.js';

const image = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) } as const;
const audio = { kind: 'audio', mimeType: 'audio/pcm', bytes: new Uint8Array([3, 4]) } as const;
const scope = { accountId: 'requester', serverId: 'background-home' };

function fixture() {
    const attempt = new AbortController();
    const source = new AbortController();
    const readImage = vi.fn(async () => image);
    const prepare = vi.fn((_media?: VoiceMediaInput, _signal?: AbortSignal) => 'answered');
    const host = {
        signal: attempt.signal,
        mergeSignals: ([first, second]: readonly [AbortSignal, AbortSignal | undefined]) => ({
            signal: second ? AbortSignal.any([first, second]) : first, dispose() {},
        }),
        readAccountScope: () => scope,
        accountScopesEqual: (a: typeof scope, b: typeof scope) => a.accountId === b.accountId && a.serverId === b.serverId,
    } as unknown as VoiceVisualFeatureHost;
    const turn: MountedVoiceVisualTurn = {
        turnId: 'turn-1', text: 'What changed?', accountScope: scope,
        source: { label: 'Selected region', signal: source.signal, readImage },
    };
    return { host, prepare, readImage, source, turn };
}

describe('client multimodal turns', () => {
    it('sends the shared image and held audio on the same turn', async () => {
        const { host, prepare, turn } = fixture();
        await expect(prepareMountedVoiceVisualTurn(host, { ...turn, audio }, { native: 'Selected provider', audio: true, prepare }))
            .resolves.toEqual({ status: 'sent', result: 'answered' });
        expect(prepare.mock.calls[0]?.[0]).toEqual({ turnId: 'turn-1', text: 'What changed?', parts: [audio, image] });
    });

    it('uses only the helper of the Home that Voice runs on', async () => {
        const { host, prepare, readImage, turn } = fixture();
        const describeImage = vi.fn(async () => 'The checkbox is selected.');
        const helper = { accountScope: scope, destination: 'Background Home visual helper', describeImage };
        await expect(prepareMountedVoiceVisualTurn(host, {
            ...turn, helper: { ...helper, accountScope: { ...scope, serverId: 'foreground-home' } },
        }, { native: null, prepare })).resolves.toEqual({ status: 'refused', code: 'observation_unavailable' });
        expect(readImage).not.toHaveBeenCalled();
        expect(describeImage).not.toHaveBeenCalled();

        await prepareMountedVoiceVisualTurn(host, { ...turn, helper }, { native: null, prepare });
        expect(describeImage).toHaveBeenCalledWith(image, expect.any(AbortSignal));
        expect(prepare.mock.calls).toEqual([[{
            turnId: 'turn-1', text: 'What changed?', parts: [{ kind: 'image_description', text: 'The checkbox is selected.' }],
        }, expect.any(AbortSignal)]]);
    });

    it('drops a delayed helper result after the shared source retires', async () => {
        const { host, prepare, source, turn } = fixture();
        let finish!: (text: string) => void;
        let started!: () => void;
        const describing = new Promise<void>(resolve => { started = resolve; });
        const describeImage = () => new Promise<string>(resolve => { finish = resolve; started(); });
        const pending = prepareMountedVoiceVisualTurn(host, {
            ...turn, helper: { accountScope: scope, destination: 'helper', describeImage },
        }, { native: null, prepare });
        await describing;
        source.abort();
        finish('late description');
        await expect(pending).resolves.toEqual({ status: 'refused', code: 'tool_cancelled' });
        expect(prepare).not.toHaveBeenCalled();
    });

    it('refuses audio the provider cannot take and a source without a picture', async () => {
        const { host, prepare, readImage, turn } = fixture();
        await expect(prepareMountedVoiceVisualTurn(host, { ...turn, audio }, { native: 'Voice', prepare }))
            .resolves.toEqual({ status: 'refused', code: 'audio_unavailable' });
        expect(readImage).not.toHaveBeenCalled();
        await expect(prepareMountedVoiceVisualTurn(host, {
            ...turn, source: { ...turn.source, readImage: async () => null },
        }, { native: 'Voice', prepare })).resolves.toEqual({ status: 'refused', code: 'observation_unavailable' });
        expect(prepare).not.toHaveBeenCalled();
    });
});
