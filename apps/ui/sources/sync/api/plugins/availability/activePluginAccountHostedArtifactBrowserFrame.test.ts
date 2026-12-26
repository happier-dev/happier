import { describe, expect, it, vi } from 'vitest';

import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1Schema,
} from '@happier-dev/protocol/plugins/availability';

import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { t } from '@/text';

import {
    createActivePluginAccountHostedArtifactBrowserFrameIssuer,
    type ActivePluginAccountHostedArtifactBrowserFrameIssuerDependencies,
} from './activePluginAccountHostedArtifactBrowserFrame';

const scope: ServerAccountScope = Object.freeze({
    serverId: 'server-a',
    accountId: 'account-a',
});

const release = Object.freeze({
    pluginId: 'com.acme.hosted',
    version: '1.2.3',
});

const slot = Object.freeze({
    contributionId: 'hosted',
    artifactId: 'hosted',
    tier: 'hostedWeb' as const,
    platform: 'web' as const,
});

const expectedArtifactDigest = PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1Schema
    .shape.expectedArtifactDigest.parse(`sha256:${'a'.repeat(64)}`);

function createLifetime() {
    let current = true;
    const retireListeners = new Set<() => void>();
    const lifetime: ActiveServerAccountScopeLifetime = Object.freeze({
        scope,
        isCurrent: () => current,
        onRetire: (listener) => {
            retireListeners.add(listener);
            return Object.freeze({ dispose: () => retireListeners.delete(listener) });
        },
    });
    return Object.freeze({
        lifetime,
        retire: () => {
            current = false;
            for (const listener of [...retireListeners]) listener();
        },
    });
}

function createIssuer(params: Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    request: (path: string, init?: RequestInit) => Promise<Response>;
    getServerSnapshot?: ActivePluginAccountHostedArtifactBrowserFrameIssuerDependencies['getServerSnapshot'];
}>) {
    const captureRequestAuthority = vi.fn(async () => Object.freeze({
        request: params.request,
    }));
    const issuer = createActivePluginAccountHostedArtifactBrowserFrameIssuer({
        getServerSnapshot: params.getServerSnapshot ?? (() => Object.freeze({
            serverId: scope.serverId,
            generation: 7,
        })),
        captureRequestAuthority,
    });
    return Object.freeze({ issuer, captureRequestAuthority });
}

function input(accountLifetime: ActiveServerAccountScopeLifetime) {
    return Object.freeze({
        accountLifetime,
        release,
        slot,
        expectedArtifactDigest,
    });
}

describe('active Account browser Artifact-frame issuer', () => {
    it('uses only the exact scoped Availability issue action and returns its strict HTTPS capability URL', async () => {
        const { lifetime } = createLifetime();
        const request = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({
            url: 'https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/hwb1.fixture.signature/',
            expiresAt: 1_800_000_000_000,
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        const current = createIssuer({ lifetime, request });

        await expect(current.issuer.issue(input(lifetime))).resolves.toEqual({
            kind: 'available',
            value: {
                url: 'https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/hwb1.fixture.signature/',
                expiresAt: 1_800_000_000_000,
            },
        });

        expect(current.captureRequestAuthority).toHaveBeenCalledWith({
            scope,
            activeRequest: expect.any(Function),
        });
        expect(request).toHaveBeenCalledTimes(1);
        const [path, init] = request.mock.calls[0]!;
        expect(path).toBe(PluginAvailabilityActionHttpPathsV1[
            'account.plugins.availability.uiArtifact.browserFrame.issue'
        ]);
        expect(JSON.parse(String(init?.body))).toEqual({
            release,
            ...slot,
            expectedArtifactDigest,
        });
        expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    });

    it('keeps E2EE browser issuance typed unavailable without attempting an Artifact read path', async () => {
        const { lifetime } = createLifetime();
        const request = vi.fn(async () => new Response(JSON.stringify({
            error: 'plugin_ui_artifact_browser_e2ee_unavailable',
        }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        }));
        const current = createIssuer({ lifetime, request });

        await expect(current.issuer.issue(input(lifetime))).resolves.toEqual({
            kind: 'unavailable',
            code: 'plugin_ui_artifact_browser_e2ee_unavailable',
        });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('fails closed when a supported predecessor server has no browser-frame issue action', async () => {
        const { lifetime } = createLifetime();
        const request = vi.fn(async () => new Response(JSON.stringify({
            error: 'Not found',
        }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
        }));
        const current = createIssuer({ lifetime, request });

        await expect(current.issuer.issue(input(lifetime))).resolves.toEqual({
            kind: 'unavailable',
            code: 'transport_unavailable',
        });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it.each([
        // Captured live on Design B: issuance reached the server, but no
        // Account release or hosted Artifact existed for this bundled view.
        ['plugin_ui_artifact_not_found', 404, 'pluginRuntime.sourceUnavailable', 'retry'],
        ['plugin_release_content_conflict', 409, 'pluginRuntime.viewNotCurrent', 'managePlugin'],
        ['plugin_ui_artifact_invalid_content', 400, 'pluginRuntime.authorFailure', 'managePlugin'],
        ['plugin_account_not_found', 404, 'pluginRuntime.sourceUnavailable', 'retry'],
        ['plugin_availability_authentication_required', 401, 'connectionStatus.summary.signInAgain', null],
        ['plugin_availability_invalid_request', 400, 'pluginRuntime.invalidParameters', null],
    ] as const)('preserves %s from HTTP refusal through the surface presentation', async (code, status, messageKey, recoveryKind) => {
        const { lifetime } = createLifetime();
        const current = createIssuer({
            lifetime,
            request: async () => Response.json({ error: code }, { status }),
        });

        const result = await current.issuer.issue(input(lifetime));
        expect(result).toEqual({ kind: 'unavailable', code });
        if (result.kind !== 'unavailable') throw new Error('Expected the server refusal');

        const presentation = resolvePluginSurfaceStatePresentation({
            state: 'unavailable',
            reasonCode: result.code,
        });
        expect(presentation.diagnosticCode).toBe(code);
        expect(presentation.card?.reason).toBe(t(messageKey));
        expect(presentation.recoveryAction?.kind ?? null).toBe(recoveryKind);
    });

    it('keeps an absent dedicated browser Artifact origin as a typed hosting failure', async () => {
        const { lifetime } = createLifetime();
        const request = vi.fn(async () => new Response(JSON.stringify({
            error: 'plugin_ui_artifact_hosting_unsupported',
        }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
        }));
        const current = createIssuer({ lifetime, request });

        await expect(current.issuer.issue(input(lifetime))).resolves.toEqual({
            kind: 'unavailable',
            code: 'plugin_ui_artifact_hosting_unsupported',
        });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('preserves the Account owner\'s explicit Artifact-hosting opt-out instead of misreporting transport failure', async () => {
        const { lifetime } = createLifetime();
        const request = vi.fn(async () => new Response(JSON.stringify({
            error: 'plugin_ui_artifact_hosting_not_opted_in',
        }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        }));
        const current = createIssuer({ lifetime, request });

        await expect(current.issuer.issue(input(lifetime))).resolves.toEqual({
            kind: 'unavailable',
            code: 'plugin_ui_artifact_hosting_not_opted_in',
        });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('drops a capability response that arrives after its Account lifetime retires', async () => {
        const active = createLifetime();
        const request = vi.fn(async () => {
            active.retire();
            return new Response(JSON.stringify({
            url: 'https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/hwb1.fixture.signature/',
                expiresAt: 1_800_000_000_000,
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });
        const current = createIssuer({ lifetime: active.lifetime, request });

        await expect(current.issuer.issue(input(active.lifetime))).resolves.toEqual({
            kind: 'unavailable',
            code: 'account_scope_changed',
        });
    });
});
