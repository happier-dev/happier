import { describe, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createPluginSurfaceHostApiError, readPluginSurfaceHostApiErrorPayload } from './createPluginSurfaceHostApi';
import { executeWithHostedTermsConsent } from './pluginSurfaceHostedTerms';

const request = {
    version: 1 as const, requestId: 'site-move',
    surface: { pluginId: 'happier.seo', contributionId: 'site-page', surfaceId: 'site-page',
        placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
        resourceScope: [], diagnostics: [] },
    method: 'executeAction' as const,
    payload: { action: { pluginId: 'happier.seo', localId: 'sites/move' },
        input: { siteId: 'site-1', destination: { kind: 'cloud' } } },
};

describe('mounted plugin Cloud Terms consent', () => {
    it('replays a refused move only after the person accepts the versioned Terms', async () => {
        const execute = vi.fn<Parameters<typeof executeWithHostedTermsConsent>[2]>(async next =>
            JSON.stringify(next).includes('termsAcceptance') ? { placement: { kind: 'cloud' } }
                : createPluginSurfaceHostApiError('terms_acceptance_required'));
        const ask = vi.fn(async () => true);
        const result = await executeWithHostedTermsConsent(request, { activeMountedUi: true }, execute, ask);
        expect(result).toEqual({ placement: { kind: 'cloud' } });
        expect(ask).toHaveBeenCalledOnce();
        expect(execute).toHaveBeenCalledTimes(2);
        expect(execute.mock.calls[1]![0]).toHaveProperty('payload.input', { siteId: 'site-1',
            destination: { kind: 'cloud' }, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } });
    });

    it('does not assent for an unmounted caller or a person who declines', async () => {
        const execute = vi.fn(async () => createPluginSurfaceHostApiError('terms_acceptance_required'));
        const ask = vi.fn(async () => false);
        const remote = await executeWithHostedTermsConsent(request, {}, execute, ask);
        expect(readPluginSurfaceHostApiErrorPayload(remote)?.code).toBe('terms_acceptance_required');
        expect(ask).not.toHaveBeenCalled();
        const declined = await executeWithHostedTermsConsent(request, { activeMountedUi: true }, execute, ask);
        expect(readPluginSurfaceHostApiErrorPayload(declined)?.code).toBe('terms_acceptance_declined');
        expect(execute).toHaveBeenCalledTimes(2);
    });
});
