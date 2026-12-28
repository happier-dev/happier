import { describe, expect, it } from 'vitest';

import { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';

describe('Public session input handoff', () => {
    it.each(['existing', 'new'] as const)('passes the prepared media receipt to the %s Composer callback', async kind => {
        const session = { serverId: 'home', sessionId: 'session' };
        const receipt = Object.freeze({});
        const request = SessionInputHandoffInputV1Schema.parse({
            v: 1, delivery: 'compose', idempotencyKey: 'media-draft',
            sessionChoice: kind === 'existing' ? { kind, session: session.sessionId } : { kind },
            ...(kind === 'new' ? { newSession: { kind: 'new', seed: {} } } : {}),
            input: { text: 'Describe this image.', mediaSource: 'image' },
        });
        let received: object | undefined;
        const result = await runSessionInputHandoffV1(request, {
            async send() { throw new Error('Expected an editable draft'); },
            async prepareMedia(source) {
                expect(source).toBe('image');
                return { receipt };
            },
            async compose(_session, _input, _signal, media) {
                received = media?.receipt;
                return { ok: true, result: 'composed' };
            },
            async author(_seed, _input, _signal, media) {
                received = media?.receipt;
                return { ok: true, result: { kind: 'opened', draftId: 'media-draft', destination: 'newSession' } };
            },
        }, { resolvedSession: session });
        expect(result.kind).toBe(kind === 'existing' ? 'composed' : 'authoringResult');
        expect(received).toBe(receipt);
    });
});
