import { describe, expect, it } from 'vitest';

import { readPluginWebhookSignedVerifierV1 } from './catalog';

// GitLab webhook delivery headers, docs.gitlab.com/user/project/integrations/webhooks/
// (read 2026-11-12): token authentication, not a body signature; Webhook-UUID
// identifies the delivery whereas Event-UUID can be shared by recursive hooks.
describe('GitLab webhook token verifier', () => {
    function verifier(secret = 'gitlab-token') {
        const entry = readPluginWebhookSignedVerifierV1('gitlab_token_v1');
        expect(entry).not.toBeNull();
        return entry!.createVerifier(secret);
    }

    it('uses documented headers and authenticates exact tokens independently of body bytes', () => {
        expect(readPluginWebhookSignedVerifierV1('gitlab_token_v1')).toMatchObject({
            signatureHeader: 'x-gitlab-token', deliveryIdHeader: 'x-gitlab-webhook-uuid', eventHeader: 'x-gitlab-event',
        });
        const candidate = verifier('token, with punctuation');
        candidate.update(new Uint8Array([0, 255, 4]));
        expect(candidate.verify('token, with punctuation')).toBe(true);
        expect(candidate.verify('token, with punctuation')).toBe(false);
        expect(() => candidate.update(new Uint8Array())).toThrow();
    });

    it('refuses missing, duplicate, malformed, empty and wrong tokens without throwing', () => {
        for (const header of [undefined, null, '', ['gitlab-token'], ['gitlab-token', 'gitlab-token'], 42,
            'wrong-token', 'gitlab-toke', 'gitlab-token-extra', ' gitlab-token', 'gitlab-token\n', 'gitlab-token\0']) {
            expect(verifier().verify(header)).toBe(false);
        }
        expect(verifier('').verify('')).toBe(false);
    });
});
