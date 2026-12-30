import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    ProviderConnectionIdSchema,
    ProviderCredentialTransportV1Schema,
    TeamCredentialDirectMaterialPreparationResponseV1Schema,
} from "@happier-dev/protocol";
import { computeTeamCredentialSourceMemberKeyV1 } from "@happier-dev/protocol/teams";
import type { TeamCredentialSourceSnapshot } from "@/providers/broker/teamCredentialSourceSnapshot";

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const mocks = vi.hoisted(() => ({
    hasPinnedArchiveManagedInstall: vi.fn(),
    hasAgentCliManagedInstallForRuntime: vi.fn(),
    acquireRuntimeRegistryLease: vi.fn(),
    activateOnDemand: vi.fn(),
    prepareDirectMaterial: vi.fn(),
    readdir: vi.fn(),
}));

vi.mock("@/packagedRuntime/installables/sourceAdapters/pinnedArchive", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/packagedRuntime/installables/sourceAdapters/pinnedArchive")>();
    return {
        ...actual,
        hasPinnedArchiveManagedInstall: (...args: unknown[]) => mocks.hasPinnedArchiveManagedInstall(...args),
    };
});

vi.mock("@happier-dev/cli-common/agents", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/cli-common/agents")>();
    return {
        ...actual,
        hasAgentCliManagedInstallForRuntime: (...args: unknown[]) => mocks.hasAgentCliManagedInstallForRuntime(...args),
    };
});

vi.mock("@/agent/runtime/registry/activationDemand", () => ({
    activateAgentRuntimeContributionOnDemand: (...args: unknown[]) => mocks.activateOnDemand(...args),
}));

vi.mock("@/plugins/runtime/reload/runtimeLease", () => ({
    acquireAuthoritativePluginRuntimeRegistryLease: (...args: unknown[]) => mocks.acquireRuntimeRegistryLease(...args),
}));

vi.mock("@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialProducer", () => ({
    prepareTeamCredentialDirectMaterial: (...args: unknown[]) => mocks.prepareDirectMaterial(...args),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        readdir: (...args: unknown[]) => mocks.readdir(...args),
    };
});

import { executeAgentInstall } from "@/capabilities/installJobs/executeAgentInstall";
import { listExistingConnectedServiceHomeSelections } from "@/daemon/connectedServices/homes/inventory";
import { resolveExternalSessionObservationLinkInputsBatch } from "@/api/session/external/leases/resolveExternalSessionObservationLinkInput";
import { reconcileTeamCredentialDirectMaterial } from "@/daemon/connectedServices/directMaterial/reconcileTeamCredentialDirectMaterial";

describe("W87 CLI Parallel I/O P5 cost contracts", () => {
    beforeEach(() => {
        mocks.hasPinnedArchiveManagedInstall.mockReset();
        mocks.hasAgentCliManagedInstallForRuntime.mockReset();
        mocks.acquireRuntimeRegistryLease.mockReset();
        mocks.activateOnDemand.mockReset();
        mocks.prepareDirectMaterial.mockReset();
        mocks.readdir.mockReset();
    });

    it("W2: executeAgentInstall checks in-use managed CLI and dependencies concurrently", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        mocks.hasAgentCliManagedInstallForRuntime.mockImplementation(async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(25);
            inFlight -= 1;
            return false;
        });
        mocks.hasPinnedArchiveManagedInstall.mockImplementation(async ({ installId }: { installId: string }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(25);
            inFlight -= 1;
            return installId === "dep.4";
        });

        const deps = Array.from({ length: 5 }, (_, idx) => ({
            provenance: "external" as const,
            source: { kind: "path" as const },
            pluginId: "plugin.alpha",
            manifestPath: "/tmp/plugin.alpha/plugin.json",
            definition: {
                id: `dep-${idx}`,
                title: `Dep ${idx}`,
                executable: `dep-${idx}`,
                sources: [
                    {
                        kind: "pinnedArchive" as const,
                        installId: `dep.${idx}`,
                        version: "1.0.0",
                        assetsByPlatform: {
                            "linux-x64": {
                                archiveUrl: "https://example.test/a.tgz",
                                executableSubpath: `bin/dep-${idx}`,
                                sha256: "a".repeat(64),
                            },
                        },
                    },
                ],
            },
        }));

        const { outcome } = await executeAgentInstall(
            {
                agentId: "agent-a",
                intent: "install",
                force: false,
                consent: { vendorRecipe: false },
            } as never,
            new AbortController().signal,
            {
                registry: {
                    agents: [],
                    managedDependencies: deps,
                } as never,
                agent: {
                    id: "agent-a",
                    runtimeSpec: { id: "agent-a", title: "Agent A", managedInstall: true, manualInstallKind: "none" },
                    title: "Agent A",
                    identity: { pluginId: "plugin.alpha", localId: "agent-a" },
                    cliMetadata: {
                        install: {
                            managed: true,
                            manual: { kind: "none" },
                        },
                    },
                } as never,
                env: {},
                platform: "linux",
                arch: "x64",
                admittedOperation: { runtimeManagedDependencyId: null },
                isTargetInUse: () => true,
                onEvent: () => {},
            },
        );

        expect(outcome.kind).toBe("failed");
        if (outcome.kind === "failed") {
            expect(outcome.code).toBe("in_use");
        }
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W3b: listExistingConnectedServiceHomeSelections reads service directories concurrently", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const dirEntry = (name: string) => ({ name, isDirectory: () => true });

        mocks.readdir.mockImplementation(async (dir: string) => {
            if (dir.endsWith("/connected-services/homes")) {
                return [
                    dirEntry("svc-0"),
                    dirEntry("svc-1"),
                    dirEntry("svc-2"),
                    dirEntry("svc-3"),
                    dirEntry("svc-4"),
                ];
            }
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(25);
            inFlight -= 1;
            if (dir.endsWith("/groups")) {
                return [dirEntry("grp-1")];
            }
            return [dirEntry("prof-a"), dirEntry("groups")];
        });

        const selections = await listExistingConnectedServiceHomeSelections("/tmp/server-dir");
        expect(selections).toHaveLength(10);
        expect(selections[0]?.serviceDirectoryName).toBe("svc-0");
        expect(selections[9]?.serviceDirectoryName).toBe("svc-4");
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W5: resolveExternalSessionObservationLinkInputsBatch activates unique agent contributions concurrently", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const agentIds = ["agent-0", "agent-1", "agent-2", "agent-3", "agent-4"];

        mocks.activateOnDemand.mockImplementation(async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(25);
            inFlight -= 1;
            return [];
        });
        mocks.acquireRuntimeRegistryLease.mockResolvedValue({
            registry: {
                agentRuntimesByAgentId: new Map(),
                contributes: {
                    agentDefinitionsById: new Map(),
                    externalSessionSourcesByAgentId: new Map(),
                },
            },
            release: async () => {},
        });

        const items = agentIds.map((agentId, idx) => ({
            sessionId: `sess-${idx}`,
            linked: {
                agentId: agentId as never,
                remoteSessionId: `remote-${idx}`,
                linkGeneration: "1000",
                source: { kind: "alphaStore" },
                metadata: {
                    externalSessionV1: {
                        v: 1,
                        agentId,
                        machineId: "m-1",
                        remoteSessionId: `remote-${idx}`,
                        source: { kind: "alphaStore" },
                        qualifiedIdentity: {
                            v: 1,
                            agent: { pluginId: `plugin.${agentId}`, localId: agentId },
                            source: { kind: "alphaStore", contractVersion: 1 },
                        },
                        linkedAtMs: 1_000,
                    },
                },
            },
        }));

        const results = await resolveExternalSessionObservationLinkInputsBatch({
            items: items as never,
            accountProjection: null,
        });

        expect(results).toHaveLength(5);
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W8: reconcileTeamCredentialDirectMaterial prepares recipient envelopes concurrently while preserving batch order", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        const sourceMember = Object.freeze({
            kind: "provider_credential_slot" as const,
            connectionId: ProviderConnectionIdSchema.parse("pc_source"),
            credentialSlotId: "apiKey",
        });
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(sourceMember);
        const sourceSnapshot: TeamCredentialSourceSnapshot = Object.freeze({
            currentness: Object.freeze({
                sourceMember,
                sourceVersion: "source-v2",
                readCurrentness: async () => 'current' as const,
                isCurrent: async () => true,
            }),
            material: Object.freeze({
                kind: "provider_api_key" as const,
                value: "secret-val",
                runtimeBinding: Object.freeze({
                    provider: Object.freeze({
                        identity: Object.freeze({ pluginId: "provider.alpha", localId: "alpha" }),
                        definitionRevision: 1,
                    }),
                    endpoints: [Object.freeze({
                        endpointTemplateId: "responses",
                        normalizedUrl: "https://api.example.test/v1",
                        protocol: "openai-responses" as const,
                        publicHeaders: Object.freeze({}),
                        credentialTransport: ProviderCredentialTransportV1Schema.parse({
                            id: "api-key",
                            protocols: ["openai-responses"],
                            uses: ["runtime"],
                            destination: Object.freeze({ kind: "httpHeader" as const, name: "Authorization", format: "bearer" as const }),
                        }),
                    })],
                }),
            }),
        });

        mocks.prepareDirectMaterial.mockImplementation(async (input: { recipientAccountId: string; expected: { expectedResourceRevision: number; publishedSourceVersion: string | null } }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(25);
            inFlight -= 1;
            return {
                ok: true as const,
                item: {
                    recipientAccountId: input.recipientAccountId,
                    sourceMemberKey,
                    sourceVersion: "source-v2",
                    recipientMode: "plain" as const,
                    recipientContentPublicKeyFingerprint: null,
                    stored: { t: "plain" as const, v: { recipientAccountId: input.recipientAccountId } },
                    expectedResourceRevision: input.expected.expectedResourceRevision,
                    expectedStoredSourceVersion: null,
                    expectedPublishedSourceVersion: input.expected.publishedSourceVersion,
                },
            };
        });

        const recipients = Array.from({ length: 6 }, (_, idx) => ({
            recipientAccountId: `recipient-${idx}`,
            recipientMode: "plain" as const,
            recipientContentPublicKeyFingerprint: null,
            recipientContentPublicKey: null,
            expectedStoredSourceVersion: null,
            storedTupleCurrent: false,
        }));
        const page = TeamCredentialDirectMaterialPreparationResponseV1Schema.parse({
            homeServerIdentityId: "home",
            teamId: "team-1",
            resourceId: "res-1",
            resourceRevision: 3,
            source: {
                v: 1,
                kind: "provider_connection",
                connectionId: sourceMember.connectionId,
                connectionSecurityFingerprint: "connection-security:v1:test",
                credentialSlotId: "apiKey",
            },
            sourceMember,
            sourceCredentialIncarnation: null,
            publishedSourceVersion: null,
            recipients,
            nextCursor: null,
        });

        const uploadedOrder: string[] = [];
        const result = await reconcileTeamCredentialDirectMaterial({
            shareAdmission: plainShareAdmission(), teamId: "team-1",
            resourceId: "res-1",
            sourceMemberKey,
            fetchPreparation: async () => page,
            resolveSourceSnapshot: async () => sourceSnapshot,
            upsert: async (body) => {
                uploadedOrder.push(...body.items.map((item) => item.recipientAccountId));
                return {
                    results: body.items.map((item) => ({
                        status: "stored" as const,
                        recipientAccountId: item.recipientAccountId,
                        sourceMemberKey: item.sourceMemberKey,
                        sourceVersion: item.sourceVersion,
                    })),
                };
            },
            withdrawPublication: async () => ({ ok: true }),
        });

        expect(result).toEqual({ ok: true, prepared: 6 });
        expect(uploadedOrder).toEqual(recipients.map((r) => r.recipientAccountId));
        expect(maxInFlight).toBeGreaterThanOrEqual(6);
    });
});
