import { describe, expect, it } from 'vitest';

import {
    SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES,
    decodeServerFeaturesResponse,
    parseServerFeatures,
    readHomeHostFact,
} from './serverFeaturesParse';

function createValidFeaturesResponse() {
    return {
        features: {
            bugReports: { enabled: true },
            automations: { enabled: false },
            sharing: {
                session: { enabled: true },
                public: { enabled: true },
                contentKeys: { enabled: true },
                pendingQueueV2: { enabled: false },
            },
            voice: { enabled: false },
            social: { friends: { enabled: true } },
            auth: {
                recovery: { providerReset: { enabled: false } },
                ui: { recoveryKeyReminder: { enabled: true } },
            },
        },
        capabilities: {
            bugReports: {
                providerUrl: 'https://reports.happier.dev',
                defaultIncludeDiagnostics: true,
                maxArtifactBytes: 10485760,
                acceptedArtifactKinds: ['ui-mobile', 'ui-desktop', 'cli', 'daemon', 'server', 'stack-service', 'user-note'],
                uploadTimeoutMs: 120000,
                contextWindowMs: 30 * 60 * 1000,
            },
            voice: { configured: false, provider: null, requested: false, disabledByBuildPolicy: false },
            retention: {
                policyVersion: 1,
                enabled: true,
                sessions: {
                    mode: 'delete_inactive',
                    inactivityDays: 30,
                    requires: ['updatedAt', 'lastActiveAt'],
                },
                accountChanges: { mode: 'delete_older_than', days: 30 },
                voiceSessionLeases: { mode: 'keep_forever' },
                userFeedItems: { mode: 'delete_older_than', days: 90 },
                publicShareAccessLogs: { mode: 'delete_older_than', days: 30 },
                terminalAuthRequests: { mode: 'delete_older_than', days: 7 },
                accountAuthRequests: { mode: 'delete_older_than', days: 7 },
                authPairingSessions: { mode: 'delete_older_than', days: 7 },
                repeatKeys: { mode: 'delete_older_than', days: 7 },
                globalLocks: { mode: 'delete_older_than', days: 7 },
                automationRuns: { mode: 'delete_older_than', days: 30 },
                automationRunEvents: { mode: 'delete_older_than', days: 30 },
            },
            social: { friends: { allowUsername: false, requiredIdentityProviderId: 'github' } },
            oauth: { providers: { github: { enabled: true, configured: true } } },
            auth: {
                signup: { methods: [{ id: 'anonymous', enabled: true }] },
                login: { methods: [], requiredProviders: [] },
                recovery: { providerReset: { providers: [] } },
                ui: { autoRedirect: { enabled: false, providerId: null } },
                providers: {
                    github: {
                        enabled: true,
                        configured: true,
                        restrictions: { usersAllowlist: false, orgsAllowlist: false, orgMatch: 'any' },
                        offboarding: {
                            enabled: false,
                            intervalSeconds: 600,
                            mode: 'per-request-cache',
                            source: 'oauth_user_token',
                        },
                    },
                },
                misconfig: [],
            },
        },
    };
}

describe('serverFeaturesParse', () => {
    it('decodes an additive Home endpoint and retains the enabled features', async () => {
        const endpoint = { kind: 'https', url: 'https://home.example.test' };
        const payload = {
            features: { teams: { enabled: true } },
            capabilities: {},
            homeConnectionDescriptor: {
                v: 1, homeServerIdentityId: 'srv_features_home', canonicalServerUrl: endpoint.url,
                revision: 1, endpoints: [endpoint],
            },
        };
        const clean = await decodeServerFeaturesResponse(Response.json(payload));
        expect(clean?.features.teams.enabled).toBe(true);
        expect(clean?.homeConnectionDescriptor?.endpoints).toEqual([endpoint]);
        const evolved = {
            ...payload, homeConnectionDescriptor: {
                ...payload.homeConnectionDescriptor, endpoints: [{ ...endpoint, fieldFromLaterHome: true }],
            },
        };
        await expect(decodeServerFeaturesResponse(Response.json(evolved))).resolves.toEqual(clean);
    });

    it('reads a typed Home host fact and treats absent or invalid facts as unknown', () => {
        const known = { kind: 'known' as const, machineName: 'Studio', platform: 'linux' as const, mobility: 'portable' as const };
        const payload = createValidFeaturesResponse();
        expect(readHomeHostFact(parseServerFeatures({ ...payload, homeHostFact: known }))).toEqual(known);
        expect(readHomeHostFact(parseServerFeatures(payload))).toEqual({ kind: 'unknown' });
        expect(readHomeHostFact(parseServerFeatures({ ...payload, homeHostFact: { ...known, mobility: 'maybe' } })))
            .toEqual({ kind: 'unknown' });
    });
    it('rejects an oversized response before JSON parsing', async () => {
        const response = new Response(`{"padding":"${'x'.repeat(SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES)}"}`, {
            headers: { 'content-type': 'application/json' },
        });

        await expect(decodeServerFeaturesResponse(response)).resolves.toBeNull();
    });

    it('decodes a valid feature response through the byte-budgeted response owner', async () => {
        const payload = createValidFeaturesResponse();

        await expect(decodeServerFeaturesResponse(new Response(JSON.stringify(payload)))).resolves.toEqual(
            parseServerFeatures(payload),
        );
    });

    it('parses server voice support from /v1/features', () => {
        const payload = createValidFeaturesResponse();
        payload.features.voice.enabled = false;

        const out = parseServerFeatures(payload);
        expect(out?.features.voice.enabled).toBe(false);
    });

    it('rejects /v1/features responses missing required sharing keys', () => {
        const base = createValidFeaturesResponse();
        const payload = {
            ...base,
            features: {
                ...base.features,
                sharing: {
                    session: { enabled: true },
                    public: { enabled: true },
                },
            },
        };

        const out = parseServerFeatures(payload);
        expect(out).not.toBeNull();
        expect(out?.features.sharing.session.enabled).toBe(true);
        expect(out?.features.sharing.public.enabled).toBe(true);
        expect(out?.features.sharing.contentKeys.enabled).toBe(false);
        expect(out?.features.sharing.pendingQueueV2.enabled).toBe(false);
    });

    it('accepts provider-agnostic offboarding sources in /v1/features', () => {
        const payload = createValidFeaturesResponse();
        payload.capabilities.auth.providers.github.offboarding.source = 'oidc';

        const out = parseServerFeatures(payload);
        expect(out?.capabilities.auth.providers.github.offboarding.source).toBe('oidc');
    });

    it('parses server retention capabilities from /v1/features', () => {
        const payload = createValidFeaturesResponse();

        const out = parseServerFeatures(payload);

        expect(out?.capabilities.retention).toMatchObject({
            enabled: true,
            sessions: {
                mode: 'delete_inactive',
                inactivityDays: 30,
                requires: ['updatedAt', 'lastActiveAt'],
            },
            accountChanges: { mode: 'delete_older_than', days: 30 },
            voiceSessionLeases: { mode: 'keep_forever' },
        });
    });
});
