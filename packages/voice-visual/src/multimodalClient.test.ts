import { describe, expect, it, vi } from 'vitest';
import { createMultimodalClient, type VoiceMediaInput } from './multimodalClient.js';

const image = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) } as const;
const audio = { kind: 'audio', mimeType: 'audio/pcm', bytes: new Uint8Array([3, 4]) } as const;
const mergeSignals = ([first, second]: readonly [AbortSignal, AbortSignal | undefined]) => ({
    signal: second ? AbortSignal.any([first, second]) : first,
    dispose() {},
});

const scope = { accountId: 'requester', serverId: 'background-home' };

function fixture() {
    const attempt = new AbortController();
    const source = new AbortController();
    const observation = {
        label: 'Selected region',
        signal: source.signal,
        readImage: vi.fn(async () => image),
    };
    const send = vi.fn(async (_input: VoiceMediaInput, _signal: AbortSignal) => 'answered');
    const host = { signal: attempt.signal, mergeSignals, send };
    return { attempt, source, observation, host, send };
}

describe('client multimodal turns', () => {
    it('sends an approved image and held audio on the same turn', async () => {
        const { host, observation, send } = fixture();
        const client = createMultimodalClient(host, scope, () => ({ kind: 'native', destination: 'Selected provider', audio: true }));
        const review = client.reviewObservation('turn-1', observation)!;
        expect(review.disclosure).toEqual({ source: 'Selected region', destination: 'Selected provider' });
        expect(observation.readImage).not.toHaveBeenCalled();
        await expect(client.send({ turnId: 'turn-1', text: 'What changed?', audio, observation: review.attach() }))
            .resolves.toEqual({ status: 'sent', result: 'answered' });
        expect(send.mock.calls[0]?.[0]).toEqual({ turnId: 'turn-1', text: 'What changed?', parts: [audio, image] });
    });

    it('uses the helper bound to Global Voice on a background Home with no Session', async () => {
        const { host, observation, send } = fixture();
        const describeImage = vi.fn(async () => 'The checkbox is selected.');
        const readRoute = vi.fn((home: typeof scope) => home.serverId === 'background-home' && home.accountId === 'requester'
            ? { kind: 'helper' as const, destination: 'Background Home visual helper', audio: false, describeImage }
            : { kind: 'text' as const, audio: false });
        const client = createMultimodalClient(host, scope, readRoute);
        const review = client.reviewObservation('turn-1', observation)!;
        expect(review.disclosure.destination).toBe('Background Home visual helper');
        await client.send({ turnId: 'turn-1', text: 'Is it selected?', observation: review.attach() });
        expect(describeImage).toHaveBeenCalledWith(image, expect.any(AbortSignal));
        expect(send.mock.calls[0]?.[0]).toEqual({
            turnId: 'turn-1', text: 'Is it selected?', parts: [{ kind: 'image_description', text: 'The checkbox is selected.' }],
        });
    });

    it('rejects attachments from another turn or processor binding before acquiring pixels', async () => {
        const { host, observation, send } = fixture();
        const client = createMultimodalClient(host, scope, () => ({ kind: 'native', destination: 'first', audio: false }));
        const other = createMultimodalClient(host, scope, () => ({ kind: 'native', destination: 'second', audio: false }));
        const attachment = client.reviewObservation('turn-1', observation)!.attach();
        await expect(client.send({ turnId: 'turn-2', text: '', observation: attachment }))
            .resolves.toEqual({ status: 'refused', code: 'observation_not_approved' });
        await expect(other.send({ turnId: 'turn-1', text: '', observation: attachment }))
            .resolves.toEqual({ status: 'refused', code: 'observation_not_approved' });
        expect(observation.readImage).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it('drops a delayed helper result after the shared source retires', async () => {
        const { host, source, observation, send } = fixture();
        let finish!: (text: string) => void;
        const describeImage = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
        const client = createMultimodalClient(host, scope, () => ({ kind: 'helper', destination: 'helper', audio: false, describeImage }));
        const pending = client.send({ turnId: 'turn-1', text: 'Explain', observation: client.reviewObservation('turn-1', observation)!.attach() });
        await Promise.resolve();
        expect(describeImage).toHaveBeenCalledOnce();
        source.abort();
        finish('late description');
        await expect(pending).resolves.toEqual({ status: 'refused', code: 'tool_cancelled' });
        expect(send).not.toHaveBeenCalled();
    });

    it('refuses unsupported direct audio and preserves the text-only path', async () => {
        const { host, observation, send } = fixture();
        const client = createMultimodalClient(host, scope, () => ({ kind: 'text', audio: false }));
        expect(client.reviewObservation('turn-1', observation)).toBeNull();
        await expect(client.send({ turnId: 'turn-1', text: '', audio }))
            .resolves.toEqual({ status: 'refused', code: 'audio_unavailable' });
        await client.send({ turnId: 'turn-2', text: 'Continue' });
        expect(send.mock.calls).toEqual([[{ turnId: 'turn-2', text: 'Continue', parts: [] }, host.signal]]);
    });
});
