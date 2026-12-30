import { beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";

import { hostedVoiceBridgeTestEnv } from "@/app/api/routes/voice/hostedVoiceBridge.testkit";

import { resolveMachineTransferFeature } from "../machineTransferFeature";
import { resolvePeerMediationFeature } from "../peerMediationFeature";
import { resolveLocalServicesFeature } from "../localServicesFeature";
import { resolveMachineLiveStreamFeature } from "../machineLiveStreamFeature";
import { resolveSessionHandoffFeature } from "../sessionHandoffFeature";
import { resolveServerUsageAnalyticsCapabilitiesFeature } from "../serverUsageAnalyticsCapabilitiesFeature";
import { resolveSharingFeature } from "../sharingFeature";
import { resolveTerminalFeature } from "../terminalFeature";
import { resolveServerFeatureDecisions, resolveServerFeatureGate, resolveServerFeaturePayload } from "./resolveServerFeaturePayload";
import { resolveServerFeatureBuildPolicy } from "./serverFeatureBuildPolicy";
import { serverFeatureRegistry, type ServerFeatureResolver } from "./serverFeatureRegistry";
import { HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import type { FeaturesPayloadDelta } from "../types";
import { evaluateFeatureBuildPolicy, readServerEnabledBit } from "@happier-dev/protocol";
import { FeatureGatesSchema } from "@happier-dev/protocol/features/payload/featureGatesSchema";
import { accountUsageRoutePaths } from "@/app/api/routes/account/accountUsageRoutePaths";
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
    SESSION_SYSTEM_RECORDS_CONTRACT_MIGRATION,
} from "@/app/session/systemRecords/sessionSystemRecordProtocolContract";

// Prisma is the system boundary; this feature fixture exposes only the audited findMany operation.
type ProtocolActivationDatabase = Parameters<typeof initializeSessionSystemRecordsProtocolV1Activation>[0];

function fromPartial(partial: FeaturesPayloadDelta): ServerFeatureResolver {
    return () => partial;
}

function readRequiredPath(root: unknown, path: ReadonlyArray<string>): unknown {
    let current: unknown = root;
    for (const segment of path) {
        if (typeof current !== "object" || current === null) {
            throw new Error(`Expected object at "${segment}" while reading "${path.join(".")}"`);
        }
        if (!Object.prototype.hasOwnProperty.call(current, segment)) {
            throw new Error(`Missing "${segment}" while reading "${path.join(".")}"`);
        }
        current = (current as Record<string, unknown>)[segment];
    }
    return current;
}

function readOptionalPath(root: unknown, path: ReadonlyArray<string>): unknown {
    try {
        return readRequiredPath(root, path);
    } catch {
        return undefined;
    }
}

function toBase64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url");
}

async function loadMachineTunnelFeatureModule(): Promise<Record<string, any> | null> {
    const modulePath = "../machineTunnelFeature";
    return import(modulePath).catch(() => null) as Promise<Record<string, any> | null>;
}

async function loadSessionFoldersFeatureModule(): Promise<Record<string, any> | null> {
    const modulePath = "../sessionFoldersFeature";
    return import(modulePath).catch(() => null) as Promise<Record<string, any> | null>;
}

describe("resolveServerFeaturePayload", () => {
    beforeEach(() => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
    });

    it.each([
        { HAPPIER_BUILD_FEATURES_DENY: "plugins.webhooks" },
        { HAPPIER_BUILD_FEATURES_DENY: "plugins" },
        { HAPPIER_FEATURE_PLUGINS__ENABLED: "0" },
    ])("offers Home apps and public webhook URLs only with effective webhook support (%j)", (disabled) => {
        const env = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID: "github-registration",
            HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID: "github-route",
        };
        const configured = resolveServerFeaturePayload(env, serverFeatureRegistry);
        expect(configured.features.plugins.webhooks.enabled).toBe(true);
        expect(configured.capabilities.plugins).toMatchObject({
            publicWebhooks: true, homeChannelApps: [HOME_CHANNEL_APP_PLUGIN_IDS_V1.github],
        });

        const denied = resolveServerFeaturePayload({ ...env, ...disabled }, serverFeatureRegistry);
        expect(denied.features.plugins.webhooks.enabled).toBe(false);
        expect(denied.capabilities.plugins?.publicWebhooks).toBeUndefined();
        expect(denied.capabilities.plugins?.homeChannelApps).toBeUndefined();
    });

    it("advertises turn projection without operator activation", () => {
        expect(resolveServerFeaturePayload({}, serverFeatureRegistry).capabilities.session.messages.turns).toBe(true);
        expect(resolveServerFeaturePayload({}, serverFeatureRegistry).capabilities.changes?.cursorHeaderVersion).toBe(1);
    });

    it('projects the Home media endpoint and stock availability without its keys', () => {
        const endpoint = 'https://icons.example.test/api';
        const pexelsKey = 'fixture-pexels-key';
        const pixabayKey = 'fixture-pixabay-key';
        const features = resolveServerFeaturePayload({
            HAPPIER_ICONIFY_API_URL: endpoint,
            HAPPIER_PEXELS_ACCESS_KEY: pexelsKey,
            HAPPIER_PIXABAY_ACCESS_KEY: pixabayKey,
            HAPPIER_FEATURE_HAPPIER_CLOUD_BUILT_IN_CONTENT_SERVICES__ENABLED: '0',
        }, serverFeatureRegistry);
        expect(features.capabilities.mediaSources).toMatchObject({ iconifyApiUrl: endpoint, pexelsConfigured: true, pixabayConfigured: true });
        expect(readServerEnabledBit(features, 'happierCloud.builtInContentServices')).toBe(false);
        expect(JSON.stringify(features)).not.toContain(pexelsKey);
        expect(JSON.stringify(features)).not.toContain(pixabayKey);
        const defaults = resolveServerFeaturePayload({}, serverFeatureRegistry).capabilities.mediaSources;
        expect(defaults).toMatchObject({ pexelsConfigured: false, pixabayConfigured: false });
        expect(defaults?.iconifyApiUrl).toBeUndefined();
    });

    it('advertises Review origin support through the Workflow feature decision', () => {
        expect(readServerEnabledBit(resolveServerFeaturePayload({}, serverFeatureRegistry), 'workflows.reviewOriginRun')).toBe(true);
        expect(readServerEnabledBit(resolveServerFeaturePayload({
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0',
        }, serverFeatureRegistry), 'workflows.reviewOriginRun')).toBe(false);
    });

    it('advertises compact Usage delivery through the existing Usage producer and Home feature registry', () => {
        const direct = resolveServerFeaturePayload({}, [resolveServerUsageAnalyticsCapabilitiesFeature]);
        const registered = resolveServerFeaturePayload({}, serverFeatureRegistry);
        expect(readServerEnabledBit(direct, 'usage.compactBatch')).toBe(true);
        expect(readServerEnabledBit(registered, 'usage.compactBatch')).toBe(true);
        // Existing strict diagnostic children stay byte-shape compatible with incumbent readers.
        expect(registered.capabilities.usageAnalytics).toEqual(direct.capabilities.usageAnalytics);
        expect(registered.capabilities.usageAnalytics).not.toHaveProperty('compactBatch');
    });

    it('advertises public Account profiles by default with a live operator opt-out independent of Friends', () => {
        expect(readServerEnabledBit(resolveServerFeaturePayload({ HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '0' }, serverFeatureRegistry),
            'account.publicProfiles')).toBe(true);
        expect(readServerEnabledBit(resolveServerFeaturePayload({ HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED: '0' }, serverFeatureRegistry),
            'account.publicProfiles')).toBe(false);
    });

    it("publishes the released Automations bit as an alias of the final Workflow decision", () => {
        expect(readServerEnabledBit(
            resolveServerFeaturePayload({}, serverFeatureRegistry),
            "workflows",
        )).toBe(true);
        expect(readServerEnabledBit(
            resolveServerFeaturePayload({ HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "0" }, serverFeatureRegistry),
            "workflows",
        )).toBe(false);
        expect(readServerEnabledBit(
            resolveServerFeaturePayload({ HAPPIER_FEATURE_WORKFLOWS__ENABLED: "0" }, serverFeatureRegistry),
            "workflows",
        )).toBe(false);
        for (const env of [
            {},
            { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0' },
            { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '0' },
            { HAPPIER_BUILD_FEATURES_DENY: 'workflows' },
            { HAPPIER_BUILD_FEATURES_DENY: 'automations' },
        ]) {
            const payload = resolveServerFeaturePayload(env, serverFeatureRegistry);
            expect(payload.features.automations.enabled).toBe(payload.features.workflows.enabled);
        }
        expect(readServerEnabledBit(resolveServerFeaturePayload({
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '0',
        }, serverFeatureRegistry), 'workflows')).toBe(true);
    });

    it("publishes credential resources by default and keeps them dependent on Teams", () => {
        const path = ["features", "teams", "credentialResources", "enabled"];
        expect(readOptionalPath(resolveServerFeaturePayload({}, serverFeatureRegistry), path)).toBe(true);
        expect(readOptionalPath(resolveServerFeaturePayload({ HAPPIER_FEATURE_TEAMS__ENABLED: "0" }, serverFeatureRegistry), path)).toBe(false);
        expect(readOptionalPath(resolveServerFeaturePayload({ HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "0" }, serverFeatureRegistry), path)).toBe(false);
    });

    it("publishes external credential API access by default and keeps it dependent on credential resources", () => {
        const path = ["features", "teams", "credentialResources", "externalApi", "enabled"];
        expect(readOptionalPath(resolveServerFeaturePayload({}, serverFeatureRegistry), path)).toBe(true);
        expect(readOptionalPath(resolveServerFeaturePayload({
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "0",
        }, serverFeatureRegistry), path)).toBe(false);
        expect(readOptionalPath(resolveServerFeaturePayload({
            HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: "0",
        }, serverFeatureRegistry), path)).toBe(false);
    });

    it("publishes external credential API deployment readiness through the canonical feature payload", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test/prefix/",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "route-grant-key",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: toBase64Url(new Uint8Array(32).fill(9)),
        }, serverFeatureRegistry);
        expect(payload.capabilities.teams?.credentialResources.externalApi).toEqual({
            available: true,
            baseUrl: "https://home.example.test/prefix/api/provider-broker/v1",
            protocols: ["openai_responses", "openai_chat_completions", "anthropic_messages"],
        });
    });

    it('publishes sign-in policy and verified Account Service presentation at the root', () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
            HAPPIER_ACCOUNT_SERVICE_DISPLAY_NAME: ' Acme ',
        } as NodeJS.ProcessEnv, [fromPartial({
            capabilities: {
                accountDirectory: {
                    version: 1,
                    homeDirectory: true,
                    homeEnrollment: true,
                    homeLoginAssertion: {
                        keyId: 'a'.repeat(64),
                        publicKeyBase64Url: 'A'.repeat(43),
                    },
                },
            },
        })]);

        expect(payload.signInService).toEqual({ v: 1, mode: 'self' });
        expect(payload.accountServicePresentation).toEqual({ v: 1, displayName: 'Acme' });
    });

    it('drops self policy without technical Directory capability while keeping Home features live', () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
            HAPPIER_ACCOUNT_SERVICE_DISPLAY_NAME: 'Acme',
        } as NodeJS.ProcessEnv, [fromPartial({ features: { auth: { login: { keyChallenge: { enabled: true } } } } })]);

        expect(payload.signInService).toBeUndefined();
        expect(payload.accountServicePresentation).toBeUndefined();
        expect(payload.features.auth.login.keyChallenge.enabled).toBe(true);
        expect(payload.capabilities.auth.misconfig).toEqual(expect.arrayContaining([
            expect.objectContaining({ code: 'auth_sign_in_service_self_unavailable' }),
        ]));
    });

    it("throws when resolvers list is empty", () => {
        expect(() => resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [])).toThrow(/resolvers/i);
    });

    it("keeps missing and malformed relevant bits fail-closed in bit-only decisions", () => {
        for (const enabled of [undefined, "malformed", true]) {
            const resolvers = [fromPartial({ features: {
                automations: { enabled: true },
                ...(enabled === undefined ? {} : {
                    // Untrusted producer fixture: both paths must validate it at their schema boundary.
                    workflows: { enabled: enabled as boolean },
                }),
            } })];
            expect(resolveServerFeatureGate({}, resolvers, "workflows"))
                .toBe(readServerEnabledBit(resolveServerFeaturePayload({}, resolvers), "workflows") === true);
        }
        const invalid = [fromPartial({ features: {
            // Unlike Workflow's catch-to-disabled schema, this malformed gate must be refused.
            teams: { enabled: "malformed" as unknown as boolean },
        } })];
        expect(() => resolveServerFeaturePayload({}, invalid)).toThrow(/Invalid.*feature gates/);
        expect(() => resolveServerFeatureGate({}, invalid, "teams")).toThrow(/Invalid.*feature gates/);
    });

    it("validates the gate document once per distinct resolver output across repeated bit-only decisions", () => {
        const parses = vi.spyOn(FeatureGatesSchema, "safeParse");
        try {
            const env: NodeJS.ProcessEnv = { HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: "1" };
            const decisions = Array.from({ length: 5 }, () => resolveServerFeatureGate(env, serverFeatureRegistry, "deployments"));
            expect(decisions).toEqual([true, true, true, true, true]);
            expect(parses).toHaveBeenCalledTimes(1);
            // Different resolver output is a different document: validated and decided again.
            env.HAPPIER_FEATURE_DEPLOYMENTS__ENABLED = "0";
            expect(resolveServerFeatureGate(env, serverFeatureRegistry, "deployments")).toBe(false);
            expect(parses).toHaveBeenCalledTimes(2);
            expect(resolveServerFeatureGate(env, serverFeatureRegistry, "deployments"))
                .toBe(readServerEnabledBit(resolveServerFeaturePayload(env, serverFeatureRegistry), "deployments") === true);
        } finally {
            parses.mockRestore();
        }
    });

    it("does not apply build policy to the compatibility-only Connected Accounts master bit", () => {
        const env = {
            HAPPIER_BUILD_FEATURES_DENY: "connectedServices",
        } as NodeJS.ProcessEnv;

        const payload = resolveServerFeaturePayload(
            env,
            [
                fromPartial({
                    features: {
                        connectedServices: { enabled: true, quotas: { enabled: true } },
                    },
                }),
            ],
        );

        expect(payload.features.connectedServices.enabled).toBe(true);
        expect(payload.features.connectedServices.quotas.enabled).toBe(true);
    });

    it("keeps an allowlisted subordinate quota gate enabled independently", () => {
        const env = {
            HAPPIER_BUILD_FEATURES_ALLOW: "connectedServices.quotas",
        } as NodeJS.ProcessEnv;

        const buildPolicy = resolveServerFeatureBuildPolicy(env);
        expect(evaluateFeatureBuildPolicy(buildPolicy, "connectedServices.quotas")).toBe("allow");

        const payload = resolveServerFeaturePayload(
            env,
            [
                fromPartial({
                    features: {
                        connectedServices: { enabled: true, quotas: { enabled: true } },
                    },
                }),
            ],
        );

        expect(payload.features.connectedServices.enabled).toBe(true);
        expect(payload.features.connectedServices.quotas.enabled).toBe(true);
    });

    it("does not let the compatibility-only master bit disable independent quota gates", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        connectedServices: { enabled: false, quotas: { enabled: true } },
                    },
                }),
            ],
        );

        expect(payload.features.connectedServices.enabled).toBe(false);
        expect(payload.features.connectedServices.quotas.enabled).toBe(true);
    });

    it("applies dependency pruning to a fixed point when a dependency is pruned later in catalog order", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        localServices: {
                            enabled: true,
                            inventory: { enabled: true },
                            managed: { enabled: true },
                            preview: { enabled: true },
                            launcher: { enabled: true },
                        },
                        browser: {
                            enabled: false,
                            viewTargets: { enabled: true },
                        },
                    },
                }),
            ],
        );

        expect(readOptionalPath(payload, ["features", "browser", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "browser", "viewTargets", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "localServices", "launcher", "enabled"])).toBe(false);
    });

    it("enforces transitive dependencies regardless of catalog declaration order (SD-3)", () => {
        // Real out-of-order chain: `connectedServices.accountFallback` is declared BEFORE its
        // dependency `sessions.usageLimitRecovery` in the catalog. A single-pass, order-dependent
        // enforcement visits accountFallback while usageLimitRecovery still reads enabled (its own
        // dependency `sessions` is disabled and only gets enforced later), leaving accountFallback
        // incorrectly enabled. Enforcement must resolve to a fixpoint.
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        sessions: { enabled: false, usageLimitRecovery: { enabled: true } },
                        connectedServices: {
                            enabled: true,
                            accountGroups: { enabled: true },
                            accountFallback: { enabled: true },
                        },
                    },
                }),
            ],
        );

        expect(payload.features.sessions.enabled).toBe(false);
        expect(payload.features.sessions.usageLimitRecovery.enabled).toBe(false);
        expect(payload.features.connectedServices.accountFallback.enabled).toBe(false);
        // Independent siblings stay untouched.
        expect(payload.features.connectedServices.enabled).toBe(true);
        expect(payload.features.connectedServices.accountGroups.enabled).toBe(true);
    });

    it("keeps pets.sync enabled when pets.companion is disabled", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        pets: {
                            companion: { enabled: false },
                            sync: { enabled: true },
                        },
                    },
                }),
            ],
        );

        expect(readOptionalPath(payload, ["features", "pets", "companion", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "pets", "sync", "enabled"])).toBe(true);
    });

    it("annotates capabilities when build policy denies Happier Voice", () => {
        const env = {
            HAPPIER_BUILD_FEATURES_DENY: "voice.happierVoice",
        } as NodeJS.ProcessEnv;

        const buildPolicy = resolveServerFeatureBuildPolicy(env);
        expect(evaluateFeatureBuildPolicy(buildPolicy, "voice.happierVoice")).toBe("deny");

        const payload = resolveServerFeaturePayload(
            env,
            [
                fromPartial({
                    features: {
                        voice: { enabled: true, happierVoice: { enabled: true } },
                    },
                    capabilities: {
                        voice: {
                            configured: false,
                            provider: null,
                        },
                    },
                }),
            ],
        );

        expect(payload.features.voice.enabled).toBe(true);
        expect(payload.features.voice.happierVoice.enabled).toBe(false);
        expect(payload.capabilities.voice.disabledByBuildPolicy).toBe(true);
    });

    it.each([
        {
            child: 'terminal.transport.byteStream',
            parent: 'terminal.embeddedPty',
            ready: { HAPPIER_FEATURE_TERMINAL_TRANSPORT_BYTE_STREAM__ENABLED: '1' },
            disabled: { HAPPIER_FEATURE_TERMINAL_EMBEDDED_PTY__ENABLED: '0' },
        },
        {
            child: 'workflows.hostedEscrow',
            parent: 'workflows',
            ready: { HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify({ active: { id: 'fixture', secret: 'test-storage-secret' } }) },
            disabled: { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '0' },
        },
        {
            child: 'voice.happierVoice',
            parent: 'voice',
            ready: hostedVoiceBridgeTestEnv,
            disabled: { HAPPIER_FEATURE_VOICE__ENABLED: '0' },
        },
    ] as const)('reports the disabled parent for $child while keeping both gates closed', ({ child, parent, ready, disabled }) => {
        expect(readServerEnabledBit(resolveServerFeaturePayload(ready, serverFeatureRegistry), child)).toBe(true);
        expect(resolveServerFeatureGate(ready, serverFeatureRegistry, child)).toBe(true);

        const env = { ...ready, ...disabled };
        expect(readServerEnabledBit(resolveServerFeaturePayload(env, serverFeatureRegistry), child)).toBe(false);
        expect(resolveServerFeatureGate(env, serverFeatureRegistry, child)).toBe(false);
        expect(resolveServerFeatureDecisions(env, serverFeatureRegistry).find(decision => decision.featureId === child))
            .toMatchObject({ state: 'disabled', blockedBy: 'dependency', blockingDependencyId: parent });
    });

    it("enables terminal embedded PTY by default so the UI toggle can appear", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveTerminalFeature]);
        expect(payload.features.terminal.embeddedPty.enabled).toBe(true);
    });

    it("advertises the Machine Access read header on a Home that serves it", () => {
        expect(readServerEnabledBit(resolveServerFeaturePayload({}, serverFeatureRegistry), "machines.accessClassRead")).toBe(true);
        const olderHome = resolveServerFeaturePayload({}, [fromPartial({ features: { machines: { enabled: true } } })]);
        expect(readServerEnabledBit(olderHome, "machines.accessClassRead")).toBe(false);
    });

    it("enables session handoff and both released transfer routes by default", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature]);
        expect(payload.features.sessions.handoff.enabled).toBe(true);
        expect(payload.features.machines.transfer.serverRouted.enabled).toBe(true);
        expect(payload.features.machines.transfer.directPeer.enabled).toBe(true);
        // Must be bounded even when env is unset (prevents implicit unlimited server-routed streaming).
        expect(payload.capabilities.machines.transfer.serverRouted.maxBytes).toBe(2 * 1024 * 1024 * 1024);
    });

    it("advertises Session System Records v1 after the final current-version contract is active", async () => {
        await initializeSessionSystemRecordsProtocolV1Activation({
            $queryRawUnsafe: async () => [{
                migration_name: SESSION_SYSTEM_RECORDS_CONTRACT_MIGRATION,
            }],
            sessionSystemRecord: {
                findMany: async () => [],
            },
        } as unknown as ProtocolActivationDatabase);
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveSessionHandoffFeature]);

        expect(payload.capabilities.session.messages.role).toBe(true);
        expect(payload.capabilities.session.systemRecords).toEqual({ protocolVersions: [1] });
    });

    it("keeps Session System Records v1 absent until its database contract is activated", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveSessionHandoffFeature]);

        expect(payload.capabilities.session.systemRecords).toBeUndefined();
    });

    it("enables session folders by default so the UI toggle can appear", async () => {
        const mod = await loadSessionFoldersFeatureModule();
        expect(mod?.resolveSessionFoldersFeature).toBeTypeOf("function");

        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [mod!.resolveSessionFoldersFeature]);

        expect(readOptionalPath(payload, ["features", "sessions", "folders", "enabled"])).toBe(true);
    });

    it("projects the legacy folders bit from Sessions despite the retired independent opt-out", async () => {
        const mod = await loadSessionFoldersFeatureModule();
        expect(mod?.resolveSessionFoldersFeature).toBeTypeOf("function");

        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_SESSIONS_FOLDERS__ENABLED: "0",
        } as NodeJS.ProcessEnv, [mod!.resolveSessionFoldersFeature]);

        expect(readOptionalPath(payload, ["features", "sessions", "folders", "enabled"])).toBe(true);
        const disabledSessions = resolveServerFeaturePayload({ HAPPIER_BUILD_FEATURES_DENY: "sessions" }, [mod!.resolveSessionFoldersFeature]);
        expect(readOptionalPath(disabledSessions, ["features", "sessions", "folders", "enabled"])).toBe(false);
        const retiredDeny = resolveServerFeaturePayload({ HAPPIER_BUILD_FEATURES_DENY: "sessions.folders" }, [mod!.resolveSessionFoldersFeature]);
        expect(readOptionalPath(retiredDeny, ["features", "sessions", "folders", "enabled"])).toBe(true);
        expect(resolveServerFeatureGate({ HAPPIER_BUILD_FEATURES_DENY: "sessions.folders" }, serverFeatureRegistry, "sessions.folders")).toBe(true);
        expect(resolveServerFeatureDecisions({}, serverFeatureRegistry).some((decision) => decision.featureId === "sessions.folders")).toBe(false);
    });

    it("publishes the Runner surface by default while every canonical dependency still gates it", () => {
        const byDefault = resolveServerFeaturePayload({}, serverFeatureRegistry);
        expect(readOptionalPath(byDefault, ["features", "sessions", "ephemeralRunner", "enabled"])).toBe(true);
        const operatorDisabled = resolveServerFeaturePayload({ HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: "0" }, serverFeatureRegistry);
        expect(readOptionalPath(operatorDisabled, ["features", "sessions", "ephemeralRunner", "enabled"])).toBe(false);
        const withoutDrafts = resolveServerFeaturePayload({ HAPPIER_FEATURE_SESSIONS_DRAFTS__ENABLED: "0" }, serverFeatureRegistry);
        expect(readOptionalPath(withoutDrafts, ["features", "sessions", "ephemeralRunner", "enabled"])).toBe(false);
        const withoutSessions = resolveServerFeaturePayload(
            {},
            [...serverFeatureRegistry, fromPartial({ features: { sessions: { enabled: false } } })],
        );
        expect(readOptionalPath(withoutSessions, ["features", "sessions", "ephemeralRunner", "enabled"])).toBe(false);
        const withoutMachines = resolveServerFeaturePayload(
            {},
            [...serverFeatureRegistry, fromPartial({ features: { machines: { enabled: false } } })],
        );
        expect(readOptionalPath(withoutMachines, ["features", "sessions", "ephemeralRunner", "enabled"])).toBe(false);
    });

    it("publishes Code Mode by default and applies the operator opt-out and Sessions dependency", () => {
        const read = (payload: unknown) => readOptionalPath(payload, ["features", "sessions", "codeMode", "enabled"]);
        expect(read(resolveServerFeaturePayload({}, serverFeatureRegistry))).toBe(true);
        for (const raw of ["0", "false"]) {
            expect(read(resolveServerFeaturePayload({
                HAPPIER_FEATURE_SESSIONS_CODE_MODE__ENABLED: raw,
            }, serverFeatureRegistry))).toBe(false);
        }
        expect(read(resolveServerFeaturePayload({}, [
            ...serverFeatureRegistry, fromPartial({ features: { sessions: { enabled: false } } }),
        ]))).toBe(false);
    });

    it("enables agent switching from the server registry by default so the in-Session Agent rail can appear", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, serverFeatureRegistry);

        expect(readOptionalPath(payload, ["features", "sessions", "agentSwitching", "enabled"])).toBe(true);
    });

    it("supports disabling agent switching through the feature env", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_SESSIONS_AGENT_SWITCHING__ENABLED: "0",
        } as NodeJS.ProcessEnv, serverFeatureRegistry);

        expect(readOptionalPath(payload, ["features", "sessions", "agentSwitching", "enabled"])).toBe(false);
    });

    it("keeps agent switching disabled when its `sessions` dependency is disabled", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [...serverFeatureRegistry, fromPartial({ features: { sessions: { enabled: false } } })],
        );

        expect(readOptionalPath(payload, ["features", "sessions", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "sessions", "agentSwitching", "enabled"])).toBe(false);
    });

    it("relays machine tunnels by default, without concurrency defaults, until the operator turns them off", async () => {
        const mod = await loadMachineTunnelFeatureModule();
        expect(mod?.resolveMachineTunnelFeature).toBeTypeOf("function");

        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [mod!.resolveMachineTunnelFeature]);

        expect(payload.features.machines.tunnel.directPeer.enabled).toBe(true);
        expect(payload.features.machines.tunnel.serverRouted.enabled).toBe(true);
        expect(payload.capabilities.machines.tunnel.serverRouted).toMatchObject({
            maxFrameBytes: 64 * 1024,
            supportedEncodings: ["binary_frame_v2"],
            preferredEncoding: "binary_frame_v2",
            substreams: {},
        });
        expect(payload.capabilities.machines.tunnel.serverRouted.maxActiveTunnelsPerSocket).toBeUndefined();

        const turnedOff = resolveServerFeaturePayload({
            HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: "0",
        } as NodeJS.ProcessEnv, [mod!.resolveMachineTunnelFeature]);
        expect(turnedOff.features.machines.tunnel.serverRouted.enabled).toBe(false);
    });

    it("does not emit retired channel bridge gates when historic env keys are set", () => {
        const payload = resolveServerFeaturePayload(
            {
                HAPPIER_FEATURE_CHANNEL_BRIDGES__ENABLED: "0",
                HAPPIER_FEATURE_CHANNEL_BRIDGES_TELEGRAM__ENABLED: "0",
            } as NodeJS.ProcessEnv,
            serverFeatureRegistry,
        );

        expect(payload.features).not.toHaveProperty("channelBridges");
    });

    it("keeps released direct transfer advertised when server-routed transfer is disabled", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_MACHINES_TRANSFER_SERVER_ROUTED__ENABLED: "0",
        } as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature]);

        expect(payload.features.sessions.handoff.enabled).toBe(true);
        expect(payload.features.machines.transfer.serverRouted.enabled).toBe(false);
        expect(payload.features.machines.transfer.directPeer.enabled).toBe(true);
    });

    it("exposes server-routed transfer max-bytes capability when configured", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_MACHINES_TRANSFER_SERVER_ROUTED__MAX_BYTES: "16384",
        } as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature]);

        expect(payload.features.machines.transfer.serverRouted.enabled).toBe(true);
        expect(payload.capabilities.machines.transfer.serverRouted.maxBytes).toBe(16384);
    });

    it("does not advertise peer mediation signing capability without a usable private signing key", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "key_1",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: "public_key_1",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: "1900000000000",
        } as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature, resolvePeerMediationFeature]);

        expect(payload.capabilities.machines.peerMediation.grantSigningKeys).toEqual([]);
        expect(payload.capabilities.machines.peerMediation).not.toHaveProperty('directRouteGrantProofMintVersions');
        expect(payload.capabilities.machines.peerMediation.tcpTunnelRelayAuthorizationMintVersions).toEqual([]);
        expect(readOptionalPath(payload, ["features", "machines", "peerMediation", "enabled"])).toBe(false);
    });

    it("does not advertise peer mediation signing capability when the configured public key mismatches", () => {
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
        const payload = resolveServerFeaturePayload({
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "key_1",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: toBase64Url(keyPair.secretKey),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: "mismatched_public_key",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: "1900000000000",
        } as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature, resolvePeerMediationFeature]);

        expect(payload.capabilities.machines.peerMediation.grantSigningKeys).toEqual([]);
    });

    it("advertises peer mediation signing capability when the configured public key matches", () => {
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
        const payload = resolveServerFeaturePayload({
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "key_1",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: toBase64Url(keyPair.secretKey),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: toBase64Url(keyPair.publicKey),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: "1900000000000",
        } as NodeJS.ProcessEnv, [resolveSessionHandoffFeature, resolveMachineTransferFeature, resolvePeerMediationFeature]);

        expect(payload.capabilities.machines.peerMediation.grantSigningKeys).toEqual([
            {
                keyId: "key_1",
                publicKey: toBase64Url(keyPair.publicKey),
                expiresAt: 1_900_000_000_000,
            },
        ]);
        expect(payload.capabilities.machines.peerMediation).not.toHaveProperty('directRouteGrantProofMintVersions');
        expect(payload.capabilities.machines.peerMediation.tcpTunnelRelayAuthorizationMintVersions).toEqual([2]);
    });

    it.each([undefined, "generic", "personal-home", "team", "dev", "qa", "preview"])("advertises derived peer mediation, direct transfer and preview readiness for Home purpose %s", (purpose) => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_MANAGED_RELAY_PURPOSE: purpose,
            HANDY_MASTER_SECRET: "fresh-personal-home-master-secret",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
            HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: "true",
            HAPPIER_FEATURE_MACHINES_TUNNEL_ALLOWED_PORTS: "3000",
        } as NodeJS.ProcessEnv, [resolveMachineTransferFeature, resolvePeerMediationFeature, resolveLocalServicesFeature]);

        expect(readServerEnabledBit(payload, "machines.peerMediation")).toBe(true);
        expect(readServerEnabledBit(payload, "machines.transfer.directPeer")).toBe(true);
        expect(payload.capabilities.machines.peerMediation.grantSigningKeys).toHaveLength(1);
        expect(payload.capabilities.localServices.preview.pmsRelayReady).toBe(true);
    });

    it("keeps released direct transfer independent when the canonical peer-mediation signer is unavailable", () => {
        const genericPayload = resolveServerFeaturePayload({
            HAPPIER_MANAGED_RELAY_PURPOSE: "generic",
        } as NodeJS.ProcessEnv, [resolveMachineTransferFeature, resolvePeerMediationFeature]);
        const partialExplicitPayload = resolveServerFeaturePayload({
            HAPPIER_MANAGED_RELAY_PURPOSE: "generic",
            HANDY_MASTER_SECRET: "personal-home-master-secret",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "partial-operator-key",
        } as NodeJS.ProcessEnv, [resolveMachineTransferFeature, resolvePeerMediationFeature]);

        expect(readServerEnabledBit(genericPayload, "machines.peerMediation")).toBe(false);
        expect(readServerEnabledBit(genericPayload, "machines.transfer.directPeer")).toBe(true);
        expect(readServerEnabledBit(partialExplicitPayload, "machines.peerMediation")).toBe(false);
        expect(readServerEnabledBit(partialExplicitPayload, "machines.transfer.directPeer")).toBe(true);
    });

    // P1-1: `machines.peerMediation.observability` gates 3,031 LOC across four codebases and had no
    // resolver at all, so the schema default (`false`) was final and no configuration could enable
    // it while the daemon wrote on every relay flow. These three pin the gate's whole contract.
    function signingEnv(): NodeJS.ProcessEnv {
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
        return {
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: "key_1",
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: toBase64Url(keyPair.secretKey),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY: toBase64Url(keyPair.publicKey),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: "1900000000000",
        } as NodeJS.ProcessEnv;
    }

    it("does not advertise preview relay readiness with an expired signing root", () => {
        const payload = resolveServerFeaturePayload({
            ...signingEnv(),
            HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT: "1",
            HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: "true",
            HAPPIER_FEATURE_MACHINES_TUNNEL_ALLOWED_PORTS: "3000",
        }, [resolveLocalServicesFeature, resolvePeerMediationFeature]);
        expect(payload.capabilities.localServices.preview.pmsRelayReady).toBe(false);
        expect(payload.capabilities.localServices.preview.disabledReasons)
            .toContain("peer_mediation_grant_signing_unavailable");
    });

    it("keeps peer mediation observability disabled when its enabling variable is absent", () => {
        const payload = resolveServerFeaturePayload(
            signingEnv(),
            [resolveSessionHandoffFeature, resolvePeerMediationFeature],
        );

        expect(readServerEnabledBit(payload, "machines.peerMediation")).toBe(true);
        expect(readServerEnabledBit(payload, "machines.peerMediation.observability")).toBe(false);
        expect(payload.capabilities.machines.peerMediation.observability.enabled).toBe(false);
        expect(payload.capabilities.machines.peerMediation.observability.disabledReasons)
            .toContain("observability_disabled_by_server_policy");
    });

    it("enables peer mediation observability when signing and the enabling variable are configured", () => {
        const payload = resolveServerFeaturePayload(
            {
                ...signingEnv(),
                HAPPIER_FEATURE_MACHINES_PEER_MEDIATION_OBSERVABILITY__ENABLED: "true",
            } as NodeJS.ProcessEnv,
            [resolveSessionHandoffFeature, resolvePeerMediationFeature],
        );

        expect(readServerEnabledBit(payload, "machines.peerMediation.observability")).toBe(true);
        expect(payload.capabilities.machines.peerMediation.observability.enabled).toBe(true);
        expect(payload.capabilities.machines.peerMediation.observability.available).toBe(true);
        expect(payload.capabilities.machines.peerMediation.observability.disabledReasons).toEqual([]);
        // Only kinds with a production emitter are advertised; the seven emitter-less kinds are not.
        expect(payload.capabilities.machines.peerMediation.observability.supportedEventKinds)
            .toContain("flow.ready");
        expect(payload.capabilities.machines.peerMediation.observability.supportedEventKinds)
            .not.toContain("tunnel.bytes");
    });

    it("fails closed: observability stays disabled when grant signing is unavailable", () => {
        const payload = resolveServerFeaturePayload(
            {
                HAPPIER_FEATURE_MACHINES_PEER_MEDIATION_OBSERVABILITY__ENABLED: "true",
            } as NodeJS.ProcessEnv,
            [resolveSessionHandoffFeature, resolvePeerMediationFeature],
        );

        expect(readServerEnabledBit(payload, "machines.peerMediation")).toBe(false);
        expect(readServerEnabledBit(payload, "machines.peerMediation.observability")).toBe(false);
        expect(payload.capabilities.machines.peerMediation.observability.disabledReasons)
            .toContain("peer_mediation_grant_signing_unavailable");
    });

    it("advertises live-stream relay caps only when server-routed live stream is configured", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__ENABLED: "true",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_BITRATE_BPS: "64000",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_FRAMES_PER_SECOND: "12",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_FRAME_BYTES: "32000",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_DURATION_MS: "60000",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_TOTAL_BYTES: "128000",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_CONCURRENT_STREAMS_PER_ACCOUNT: "2",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_CONCURRENT_STREAMS_PER_SOCKET: "1",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__MAX_CONCURRENT_STREAMS_PER_MACHINE: "1",
        } as NodeJS.ProcessEnv, [resolveMachineLiveStreamFeature]);

        expect(payload.features.machines.liveStream.serverRouted.enabled).toBe(true);
        expect(payload.capabilities.machines.liveStream.serverRouted.caps).toMatchObject({
            maxBitrateBps: 64_000,
            maxFramesPerSecond: 12,
            maxFrameBytes: 32_000,
            maxDurationMs: 60_000,
            maxTotalBytes: 128_000,
        });
    });

    it("advertises server-routed live stream by default without requiring optional operator caps", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveMachineLiveStreamFeature]);

        expect(payload.features.machines.liveStream.directPeer).toEqual({ enabled: false });
        expect(payload.features.machines.liveStream.serverRouted.enabled).toBe(true);
        expect(payload.capabilities.machines.liveStream.serverRouted.caps).not.toBeNull();
        expect(payload.capabilities.machines.liveStream.serverRouted.disabledReason).toBeNull();
    });

    it("keeps relay explicitly disabled and ignores the retired direct live stream switch", () => {
        const payload = resolveServerFeaturePayload({
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_SERVER_ROUTED__ENABLED: "false",
            HAPPIER_FEATURE_MACHINES_LIVE_STREAM_DIRECT_PEER__ENABLED: "true",
        }, [resolveMachineLiveStreamFeature]);

        expect(payload.features.machines.liveStream.directPeer).toEqual({ enabled: false });
        expect(payload.features.machines.liveStream.serverRouted.enabled).toBe(false);
        expect(payload.capabilities.machines.liveStream.serverRouted.caps).toBeNull();
        expect(payload.capabilities.machines.liveStream.serverRouted.disabledReason).toBe("relay_not_enabled");
    });

    it("merges sibling capabilities.server fields from different resolvers", () => {
        const payload = resolveServerFeaturePayload(
            {
                HAPPIER_PUBLIC_SERVER_URL: "https://stack.example.test/",
            } as NodeJS.ProcessEnv,
            [
                resolveServerUsageAnalyticsCapabilitiesFeature,
                fromPartial({
                    capabilities: {
                        server: {
                            canonicalServerUrl: "https://stack.example.test",
                        },
                    },
                }),
                fromPartial({
                    capabilities: {
                        retention: {
                            enabled: true,
                            policyVersion: 1,
                            sessions: {
                                mode: "delete_inactive",
                                inactivityDays: 30,
                                requires: ["updatedAt", "lastActiveAt"],
                            },
                            accountChanges: { mode: "delete_older_than", days: 30 },
                            usageEvents: { mode: "keep_forever" },
                            voiceSessionLeases: { mode: "keep_forever" },
                            userFeedItems: { mode: "delete_older_than", days: 30 },
                            publicShareAccessLogs: { mode: "delete_older_than", days: 30 },
                            terminalAuthRequests: { mode: "delete_older_than", days: 7 },
                            accountAuthRequests: { mode: "delete_older_than", days: 7 },
                            authPairingSessions: { mode: "delete_older_than", days: 7 },
                            repeatKeys: { mode: "delete_older_than", days: 7 },
                            globalLocks: { mode: "delete_older_than", days: 7 },
                            automationRuns: { mode: "delete_older_than", days: 30 },
                            automationRunEvents: { mode: "delete_older_than", days: 30 },
                        },
                    },
                }),
            ],
        );

        expect(payload.capabilities.server.canonicalServerUrl).toBe("https://stack.example.test");
        expect(payload.capabilities.retention?.enabled).toBe(true);
        expect(payload.capabilities.usageAnalytics).toMatchObject({
            version: 1,
            eventsIngest: { path: accountUsageRoutePaths.analyticsEventsIngest },
            query: { path: accountUsageRoutePaths.analyticsQuery },
            legacy: {
                usageReportsPath: accountUsageRoutePaths.legacyReportsIngest,
                usageQueryPath: accountUsageRoutePaths.legacyQuery,
            },
        });
        expect(readOptionalPath(payload, ["features", "server", "usageAnalytics"])).toBeUndefined();
    });

    it("deep-merges nested feature branches from different resolvers", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        setup: {
                            relay: {
                                allowCustomRelayUrl: { enabled: false },
                            },
                        },
                    },
                }),
                fromPartial({
                    features: {
                        setup: {
                            relayAccess: {
                                allowTailscale: { enabled: false },
                            },
                        },
                    },
                }),
            ],
        );

        expect(readOptionalPath(payload, ["features", "setup", "relay", "allowCustomRelayUrl", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "setup", "relayAccess", "allowTailscale", "enabled"])).toBe(false);
    });

    it("advertises pending delivery-state support separately from the basic pending queue gate", () => {
        const payload = resolveServerFeaturePayload({} as NodeJS.ProcessEnv, [resolveSharingFeature]);

        expect(readOptionalPath(payload, ["features", "sharing", "pendingQueueV2", "enabled"])).toBe(true);
        expect(readOptionalPath(payload, ["features", "sharing", "pendingDeliveryState", "enabled"])).toBe(true);
        expect(readOptionalPath(payload, ["capabilities", "sharing", "pendingQueueV2", "deliveryState"])).toBe(true);
        expect(readOptionalPath(payload, ["capabilities", "sharing", "pendingQueueV2", "deliveryBlockedReason"])).toBe(true);
    });

    it("says whether this Home can make public links, by the check a new link goes through", () => {
        const read = (env: Record<string, string>) => readOptionalPath(
            resolveServerFeaturePayload(env as NodeJS.ProcessEnv, [resolveSharingFeature]),
            ["capabilities", "sharing", "publicLinksReady"],
        );
        const limiter = {
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER: "fixed_window",
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS: "100",
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS: "60000",
        };
        const address = { HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test", HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: "1" };
        expect(read({})).toBe(false);
        expect(read(limiter)).toBe(false);
        expect(read({ ...limiter, ...address })).toBe(true);
    });

    it("includes setup surface policy gates, and build-policy denies can disable them", () => {
        const payloadAllowed = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                resolveTerminalFeature,
            ],
        );
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relay", "allowRelaySelection", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relay", "allowHappierCloud", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relay", "allowCustomRelayUrl", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relay", "allowLocalRelayHost", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relay", "allowRemoteSshRelayHost", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relayAccess", "allowTailscale", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "setup", "relayAccess", "allowCloudflareTunnel", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "remoteHosts", "management", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadAllowed, ["features", "remoteHosts", "secretMaterial", "enabled"])).toBe(false);

        const payloadDenied = resolveServerFeaturePayload(
            {
                HAPPIER_BUILD_FEATURES_DENY: "setup.relay.allowHappierCloud,setup.relay.allowCustomRelayUrl,remoteHosts.management",
            } as NodeJS.ProcessEnv,
            [
                resolveTerminalFeature,
            ],
        );
        expect(readOptionalPath(payloadDenied, ["features", "setup", "relay", "allowRelaySelection", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadDenied, ["features", "setup", "relay", "allowHappierCloud", "enabled"])).toBe(false);
        expect(readOptionalPath(payloadDenied, ["features", "setup", "relay", "allowCustomRelayUrl", "enabled"])).toBe(false);
        expect(readOptionalPath(payloadDenied, ["features", "setup", "relay", "allowLocalRelayHost", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadDenied, ["features", "setup", "relay", "allowRemoteSshRelayHost", "enabled"])).toBe(true);
        expect(readOptionalPath(payloadDenied, ["features", "remoteHosts", "management", "enabled"])).toBe(false);
    });

    it("enforces remoteHosts.secretMaterial dependency on remoteHosts.management", () => {
        const payload = resolveServerFeaturePayload(
            {} as NodeJS.ProcessEnv,
            [
                fromPartial({
                    features: {
                        remoteHosts: {
                            management: { enabled: false },
                            secretMaterial: { enabled: true },
                        },
                    },
                }),
            ],
        );

        expect(readOptionalPath(payload, ["features", "remoteHosts", "management", "enabled"])).toBe(false);
        expect(readOptionalPath(payload, ["features", "remoteHosts", "secretMaterial", "enabled"])).toBe(false);
    });

});
