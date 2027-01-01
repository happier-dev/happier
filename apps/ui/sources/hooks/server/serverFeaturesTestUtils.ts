import { vi } from 'vitest';

import { createRootLayoutFeaturesResponse, DEFAULT_AUTH_KEY_CHALLENGE_CAPABILITIES } from '@/dev/testkit/fixtures/featureFixtures';

import { FeatureGatesSchema } from '@happier-dev/protocol/features/payload/featureGatesSchema';
import { DEFAULT_BROWSER_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import { DEFAULT_DEVICE_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/deviceCapabilities';
import { DEFAULT_LOCAL_SERVICE_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/localServiceCapabilities';
import { DEFAULT_MACHINE_LIVE_STREAM_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/machineLiveStreamCapabilities';
import { DEFAULT_MACHINE_TUNNEL_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/machineTunnelCapabilities';
import { DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS } from '@happier-dev/protocol/activity/live/remoteUpdateCapabilities';
import { DEFAULT_PEER_MEDIATION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/peerMediationCapabilities';
import { DEFAULT_PETS_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/petsCapabilities';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { DEFAULT_SHARING_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sharingCapabilities';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

type FixtureOverrides = {
    friendsEnabled?: boolean;
    friendsAllowUsername?: boolean;
    friendsRequiredIdentityProviderId?: string | null;
    voiceEnabled?: boolean;
    happierVoiceEnabled?: boolean;
    voiceConfigured?: boolean;
    automationsEnabled?: boolean;
    connectedServicesQuotasEnabled?: boolean;
    updatesOtaEnabled?: boolean;
    pairingDesktopQrMobileScanEnabled?: boolean;
    petsCompanionEnabled?: boolean;
    petsSyncEnabled?: boolean;
    oauthProviders?: Record<string, { enabled: boolean; configured: boolean }>;
    authProviders?: Record<string, { enabled: boolean; configured: boolean }>;
};

export function buildServerFeaturesResponse(overrides: FixtureOverrides = {}): FeaturesResponse {
    const oauthProviders = overrides.oauthProviders ?? { github: { enabled: true, configured: true } };
    const authProviders = overrides.authProviders ?? {
        github: {
            enabled: true,
            configured: true,
        },
    };

    const voiceEnabled = overrides.voiceEnabled ?? false;
    const happierVoiceEnabled = overrides.happierVoiceEnabled ?? voiceEnabled;
    const voiceConfigured = overrides.voiceConfigured ?? happierVoiceEnabled;

    const authProvidersWithDetails = Object.fromEntries(
        Object.entries(authProviders).map(([id, state]) => [
            id,
            {
                enabled: state.enabled,
                configured: state.configured,
                restrictions: { usersAllowlist: false, orgsAllowlist: false, orgMatch: 'any' as const },
                offboarding: {
                    enabled: false,
                    intervalSeconds: 600,
                    mode: 'per-request-cache' as const,
                    source: 'oauth_user_token',
                },
            },
        ]),
    );

    return {
        features: {
            usage: createRootLayoutFeaturesResponse().features.usage,
            artifacts: FeatureGatesSchema.shape.artifacts.parse(undefined),
            communityIndex: FeatureGatesSchema.shape.communityIndex.parse(undefined),
            plans: FeatureGatesSchema.shape.plans.parse(undefined),
            supporter: FeatureGatesSchema.shape.supporter.parse(undefined),
            happierCloud: FeatureGatesSchema.shape.happierCloud.parse(undefined),
            account: FeatureGatesSchema.shape.account.parse(undefined),
            deployments: FeatureGatesSchema.shape.deployments.parse(undefined),
            bots: FeatureGatesSchema.shape.bots.parse(undefined),
            teams: FeatureGatesSchema.shape.teams.parse(undefined),
            bugReports: { enabled: true },
            providers: {
                enabled: false,
                localDiscovery: { enabled: false },
                localModelManagement: { enabled: false },
            },
            e2ee: {
                keylessAccounts: { enabled: false },
            },
            encryption: {
                plaintextStorage: { enabled: false },
                accountOptOut: { enabled: false },
            },
            remoteHosts: {
                management: { enabled: true },
                secretMaterial: { enabled: false },
            },
            attachments: FeatureGatesSchema.shape.attachments.parse({ uploads: { enabled: true } }),
            pets: {
                companion: { enabled: overrides.petsCompanionEnabled ?? false },
                sync: { enabled: overrides.petsSyncEnabled ?? false },
            },
            automations: {
                enabled: overrides.automationsEnabled ?? true,
            },
            workflows: {
                enabled: overrides.automationsEnabled ?? true,
                hostedEscrow: { enabled: false },
                reviewOriginRun: { enabled: false },
            },
            search: {
                enabled: false,
            },
            connectedServices: {
                enabled: true,
                accountGroups: {
                    enabled: false,
                },
                accountFallback: {
                    enabled: false,
                },
                autoQuotaReset: { enabled: false },
                autoDisablePlanInvalid: { enabled: false },
                subscription: { enabled: false },
                poolQuotaLimitSelection: { enabled: false },
                quotas: {
                    enabled: overrides.connectedServicesQuotasEnabled ?? false,
                },
            },
            updates: {
                ota: {
                    enabled: overrides.updatesOtaEnabled ?? true,
                },
            },
            sharing: {
                session: { enabled: true },
                sessionMinimumView: { enabled: false },
                public: { enabled: true },
                contentKeys: { enabled: true },
                pendingQueueV2: { enabled: false },
                pendingDeliveryState: { enabled: false },
            },
            sessions: FeatureGatesSchema.shape.sessions.parse(undefined),
            machines: FeatureGatesSchema.shape.machines.parse(undefined),
            localServices: {
                enabled: false,
                inventory: { enabled: false },
                managed: { enabled: false },
                launcher: { enabled: false },
                actions: { enabled: false, terminate: { enabled: false } },
                preview: { enabled: false },
                publicPreview: { enabled: false },
                temporaryPreview: { enabled: false, quickTunnel: { enabled: false } },
            },
            browser: {
                enabled: false,
                viewTargets: { enabled: false },
                internal: { enabled: false },
                sidecar: { enabled: false },
                diagnostics: { enabled: false },
                context: { enabled: false },
                automation: { enabled: false },
                recording: { enabled: false, attachments: { enabled: false } },
            },
            plugins: {
                enabled: false,
                webhooks: { enabled: false },
                githubChannelsApp: { enabled: false },
                ui: {
                    enabled: false,
                    hostedWeb: { enabled: false },
                    reactNativeBundles: {
                        enabled: false,
                    },
                },
            },
            devices: {
                enabled: false,
                simulatorPreview: { enabled: false },
            },
            setup: {
                relay: {
                    allowRelaySelection: { enabled: true },
                    allowHappierCloud: { enabled: true },
                    allowCustomRelayUrl: { enabled: true },
                    allowLocalRelayHost: { enabled: true },
                    allowRemoteSshRelayHost: { enabled: true },
                },
                relayAccess: {
                    allowTailscale: { enabled: true },
                    allowCloudflareTunnel: { enabled: true },
                },
                machine: {
                    allowLocalMachineSetup: { enabled: true },
                    allowRemoteSshMachineSetup: { enabled: true },
                },
                ssh: {
                    nativeTransport: { enabled: false },
                },
            },
            terminal: {
                embeddedPty: { enabled: false },
                transport: {
                    byteStream: { enabled: false },
                },
            },
            voice: {
                enabled: voiceEnabled,
                happierVoice: { enabled: happierVoiceEnabled },
            },
            social: {
                friends: {
                    enabled: overrides.friendsEnabled ?? true,
                },
            },
            auth: {
                recovery: {
                    providerReset: { enabled: false },
                },
                mtls: { enabled: false },
                login: {
                    keyChallenge: { enabled: true },
                },
                pairing: {
                    desktopQrMobileScan: { enabled: overrides.pairingDesktopQrMobileScanEnabled ?? true },
                    boundQrV2: { enabled: overrides.pairingDesktopQrMobileScanEnabled ?? true },
                },
                ui: {
                    recoveryKeyReminder: { enabled: true },
                },
            },
        },
        capabilities: {
            connectedServices: { credentialDelete: { revisionGuard: false } },
            bugReports: {
                providerUrl: 'https://reports.happier.dev',
                defaultIncludeDiagnostics: true,
                maxArtifactBytes: 10 * 1024 * 1024,
                acceptedArtifactKinds: ['ui-mobile', 'daemon', 'server', 'cli'],
                uploadTimeoutMs: 20_000,
                contextWindowMs: 30 * 60 * 1_000,
            },
            voice: {
                configured: voiceConfigured,
                provider: voiceConfigured ? 'elevenlabs' : null,
                requested: voiceEnabled,
                disabledByBuildPolicy: false,
            },
            pets: DEFAULT_PETS_CAPABILITIES,
            encryption: {
                storagePolicy: 'required_e2ee',
                allowAccountOptOut: false,
                defaultAccountMode: 'e2ee',
                plainAccountSettingsAtRest: 'server_sealed',
                plainAccountCredentialsAtRest: 'server_sealed',
            },
            machines: {
                transfer: {
                    serverRouted: {
                        maxBytes: null,
                    },
                },
                tunnel: DEFAULT_MACHINE_TUNNEL_CAPABILITIES,
                liveStream: DEFAULT_MACHINE_LIVE_STREAM_CAPABILITIES,
                peerMediation: {
                    ...DEFAULT_PEER_MEDIATION_CAPABILITIES,
                },
            },
            localServices: DEFAULT_LOCAL_SERVICE_CAPABILITIES,
            browser: DEFAULT_BROWSER_CAPABILITIES,
            devices: DEFAULT_DEVICE_CAPABILITIES,
            plugins: { uiArtifactHosting: { enabled: false } },
            sharing: DEFAULT_SHARING_CAPABILITIES,
            server: {},
            serverIdentity: { serverIdentityId: null },
            social: {
                friends: {
                    allowUsername: overrides.friendsAllowUsername ?? false,
                    requiredIdentityProviderId: overrides.friendsRequiredIdentityProviderId ?? null,
                },
            },
            oauth: {
                providers: oauthProviders,
            },
            auth: {
                methods: [],
                keyChallenge: DEFAULT_AUTH_KEY_CHALLENGE_CAPABILITIES,
                signup: { methods: [{ id: 'anonymous', enabled: true }] },
                login: { methods: [{ id: 'key_challenge', enabled: true }], requiredProviders: [] },
                recovery: {
                    providerReset: { providers: [] },
                },
                mtls: {
                    mode: 'forwarded',
                    autoProvision: false,
                    identitySource: 'san_email',
                    policy: {
                        trustForwardedHeaders: false,
                        issuerAllowlist: { enabled: false, count: 0 },
                        emailDomainAllowlist: { enabled: false, count: 0 },
                    },
                },
                ui: {
                    autoRedirect: { enabled: false, providerId: null },
                },
                providers: authProvidersWithDetails,
                misconfig: [],
            },
            session: DEFAULT_SESSION_CAPABILITIES,
            liveActivities: {
                remoteUpdates: DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
            },
        },
    };
}

export async function stubServerFeaturesFetch(overrides: FixtureOverrides = {}): Promise<void> {
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();

    // Some hook tests rely on `serverFetch` paths that require an active server profile. In sharded runs,
    // other suites may have mutated persisted server state; ensure we always have an active server.
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const active = profiles.getActiveServerSnapshot();
    if (!String(active?.serverId ?? '').trim()) {
        const profile = await profiles.upsertServerProfile({ serverUrl: 'https://features.test', name: 'Features Test' });
        await profiles.setActiveServerId(profile.id, { scope: 'device' });
    }

    const response = buildServerFeaturesResponse(overrides);
    const request = vi.fn(async () => new Response(JSON.stringify(response), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', request);
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(request);
}

export async function stubServerFeaturesFetchFailure(): Promise<void> {
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();

    const profiles = await import('@/sync/domains/server/serverProfiles');
    const active = profiles.getActiveServerSnapshot();
    if (!String(active?.serverId ?? '').trim()) {
        const profile = await profiles.upsertServerProfile({ serverUrl: 'https://features.test', name: 'Features Test' });
        await profiles.setActiveServerId(profile.id, { scope: 'device' });
    }

    const request = vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/health')) {
            return new Response(null, { status: 200 });
        }
        if (url.endsWith('/v1/auth/ping')) {
            return new Response(null, { status: 200 });
        }
        throw new Error('network down');
    });
    vi.stubGlobal('fetch', request);
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(request);
}
