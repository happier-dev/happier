import { describe, expect, it } from 'vitest';
import type { SessionPublicLinkSettingsV1 } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';

import {
    mergeSessionPublicLinkWithCachedBearer,
    type SessionPublicLinkPublication,
} from './sessionPublicLinkPublication';

function settings(overrides: Partial<SessionPublicLinkSettingsV1> = {}): SessionPublicLinkSettingsV1 {
    return {
        id: 'publication-1',
        expiresAt: null,
        maxUses: null,
        useCount: 0,
        isConsentRequired: false,
        updatedAt: 1,
        ...overrides,
    };
}

function publication(overrides: Partial<SessionPublicLinkPublication> = {}): SessionPublicLinkPublication {
    return { ...settings(), token: 'cached', ...overrides };
}

describe('session public-link cached bearer', () => {
    it('keeps the last known publication when the read failed', () => {
        const previous = publication();
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: previous,
            cachedToken: 'cached',
            outcome: { ok: false },
        })).toEqual({ publication: previous, cachedToken: 'cached' });
    });

    it('clears the device-held bearer when matching settings have no address revision', () => {
        const previous = publication({ publicUrl: 'https://public.example/s/lookup#k=secret' });
        const refreshed = settings();
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: previous,
            cachedToken: 'cached',
            outcome: { ok: true, publication: refreshed },
        })).toEqual({ publication: { ...refreshed, token: null }, cachedToken: null });
    });

    it('retains the local address when only the limits and visit count change', () => {
        const previous = publication({ addressRevision: 'same-address', publicUrl: 'https://public.example/s/lookup#k=secret' });
        const refreshed = settings({ addressRevision: 'same-address', expiresAt: 9000, maxUses: 10, useCount: 1, updatedAt: 2 });
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: previous, cachedToken: 'cached', outcome: { ok: true, publication: refreshed },
        })).toEqual({ publication: { ...refreshed, token: 'cached', publicUrl: previous.publicUrl }, cachedToken: 'cached' });
    });

    it('clears the local bearer when the address changes with otherwise identical settings', () => {
        const previous = publication({ addressRevision: 'old-address' });
        const refreshed = settings({ addressRevision: 'new-address' });
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: previous, cachedToken: 'cached', outcome: { ok: true, publication: refreshed },
        })).toEqual({ publication: { ...refreshed, token: null }, cachedToken: null });
    });

    it('does not attach a cached bearer when the publication token identity is unproven', () => {
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: null,
            cachedToken: 'cached',
            outcome: { ok: true, publication: settings() },
        })).toEqual({ publication: { ...settings(), token: null }, cachedToken: null });
    });

    it('clears the bearer when the publication is authoritatively absent', () => {
        expect(mergeSessionPublicLinkWithCachedBearer({
            previousPublication: publication(),
            cachedToken: 'cached',
            outcome: { ok: true, publication: null },
        })).toEqual({ publication: null, cachedToken: null });
    });
});
