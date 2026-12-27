import { describe, expect, it, vi } from "vitest";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";

import { buildConfiguredAcpAgentSelectionV1 } from "@happier-dev/protocol/agents/executionTargetV1";
import { buildAcpConfiguredBackendV1 } from "@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1";

import { validateExistingSessionAutomationTargetTx } from "./automationExistingSessionValidation";

/**
 * Canonical layout-one owner ciphertext fixture: account-scoped blob v1 magic
 * byte 0xa1, `session_owner_metadata` kind byte 26, then filler bytes so the
 * ciphertext satisfies the structural minimum without ever being opened.
 */
const RETAINED_OWNER_CIPHERTEXT_FIXTURE = `oRoA${"A".repeat(52)}`;

function layoutOneSessionFixture(params: Readonly<{
    ownerMetadata: string;
    encryptionMode?: string;
}>) {
    return {
        id: "session-1",
        accountId: "owner",
        originKind: null,
        originRunId: null,
        encryptionMode: params.encryptionMode ?? "plain",
        metadata: JSON.stringify({
            v: 1,
            summary: { text: "Safe title", updatedAt: 1 },
        }),
        metadataLayoutVersion: 1,
        ownerMetadata: params.ownerMetadata,
    };
}

function ownerMachineAccessBoundary(mode: "plain" | "e2ee" = "plain", revokedAt: Date | null = null) {
    const machine = {
        id: "machine-1",
        accountId: "owner",
        kind: "persistent",
        installationId: "installation-1",
        revokedAt,
        replacedByMachineId: null,
        account: { encryptionMode: mode, status: "active" },
        grants: [],
        teamGrants: [],
        groupGrants: [],
        metadata: mode === "plain" ? encodePlainMachineStoredContent({
            host: "host",
            platform: "linux",
            happyCliVersion: "test",
            homeDir: "/home/test",
            happyHomeDir: "/home/test/.happier",
        }) : "encrypted-machine-metadata",
        daemonState: null,
        dataEncryptionKey: mode === "plain" ? Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") : null,
    };
    return {
        accessKey: { findMany: vi.fn(async () => [{
            machineId: machine.id,
            machine,
            session: { accountId: "owner" },
        }]) },
        machine: { findUnique: vi.fn(async () => machine) },
    };
}

describe("validateExistingSessionAutomationTargetTx", () => {
    it("rejects a non-canonical existing-session envelope before reading Session state", async () => {
        const sessionFindFirst = vi.fn();

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            templateCiphertext: JSON.stringify({
                kind: "unknown_template_envelope",
                existingSessionId: "session-1",
            }),
        })).rejects.toThrow("existing_session automation template envelope is invalid");

        expect(sessionFindFirst).not.toHaveBeenCalled();
    });

    it("does not disclose encrypted existing-session target contents to the server", async () => {
        const sessionFindFirst = vi.fn();

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "e2ee",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_encrypted_v1",
                payloadCiphertext: "ciphertext",
            }),
        })).resolves.toBeUndefined();

        expect(sessionFindFirst).not.toHaveBeenCalled();
    });

    it("accepts a plain-account layout-one target proven by current machine access correspondence", async () => {
        const machineAccess = ownerMachineAccessBoundary();
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
        }));
        const accountFindUnique = vi.fn(async () => ({ settings: null, encryptionMode: "plain" }));
        const tx = {
            session: { findFirst: sessionFindFirst },
            account: { findUnique: accountFindUnique },
            ...machineAccess,
        };

        await expect(validateExistingSessionAutomationTargetTx({
            tx: tx as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        })).resolves.toBeUndefined();

        expect(sessionFindFirst).toHaveBeenCalledWith({
            where: {
                id: "session-1",
                accountId: "owner",
            },
            select: {
                id: true,
                encryptionMode: true,
                metadata: true,
                metadataBytes: true,
                metadataLayoutVersion: true,
                ownerMetadata: true,
            },
        });
        expect(machineAccess.accessKey.findMany).toHaveBeenCalledWith({
            where: {
                accountId: "owner",
                sessionId: "session-1",
                // Availability is part of the query so any candidate row of the
                // unordered correspondence read is an available machine.
                machine: { revokedAt: null, replacedByMachineId: null },
                session: { accountId: "owner" },
            },
            select: expect.objectContaining({ machineId: true }),
        });
    });

    it("accepts an e2ee layout-one target through the same correspondence without opening owner content", async () => {
        const machineAccess = ownerMachineAccessBoundary("e2ee");
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            encryptionMode: "e2ee",
            ownerMetadata: JSON.stringify({
                t: "encrypted",
                c: RETAINED_OWNER_CIPHERTEXT_FIXTURE,
            }),
        }));
        const accountFindUnique = vi.fn(async () => ({ settings: null, encryptionMode: "e2ee" }));
        const tx = {
            session: { findFirst: sessionFindFirst },
            account: { findUnique: accountFindUnique },
            ...machineAccess,
        };

        await expect(validateExistingSessionAutomationTargetTx({
            tx: tx as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "e2ee",
            strictExistingSessionId: "session-1",
        })).resolves.toBeUndefined();

        expect(machineAccess.accessKey.findMany).toHaveBeenCalled();
    });

    it("fails typed when no available Account machine currently holds the layout-one target", async () => {
        const accessKeyFindMany = vi.fn(async () => []);
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
        }));
        const accountFindUnique = vi.fn(async () => ({ settings: null, encryptionMode: "plain" }));

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
                account: { findUnique: accountFindUnique },
                accessKey: { findMany: accessKeyFindMany },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            strictExistingSessionId: "session-1",
        })).rejects.toThrow("existing session target is unavailable for automation execution");

        expect(accessKeyFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    accountId: "owner",
                    sessionId: "session-1",
                    machine: { revokedAt: null, replacedByMachineId: null },
                    session: { accountId: "owner" },
                }),
            }),
        );
    });

    it("fails typed when the only correspondence candidate is a revoked machine", async () => {
        const machineAccess = ownerMachineAccessBoundary("plain", new Date());
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
        }));

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
                account: { findUnique: vi.fn(async () => ({ settings: null, encryptionMode: "plain" })) },
                ...machineAccess,
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            strictExistingSessionId: "session-1",
        })).rejects.toThrow("existing session target is unavailable for automation execution");

        // The same-owner re-check stays in place behind the query predicate.
        expect(machineAccess.accessKey.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    machine: { revokedAt: null, replacedByMachineId: null },
                    session: { accountId: "owner" },
                }),
            }),
        );
    });

    it("rejects a plain-account encrypted template targeting a plain layout-one Session", async () => {
        const accessKeyFindMany = vi.fn();
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            encryptionMode: "plain",
            ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
        }));

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
                account: { findUnique: vi.fn(async () => ({ settings: null, encryptionMode: "plain" })) },
                accessKey: { findMany: accessKeyFindMany },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            legacyExistingSessionId: "session-1",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_encrypted_v1",
                payloadCiphertext: "ciphertext",
                existingSessionId: "session-1",
            }),
        })).rejects.toThrow("encrypted templates in a plain account require an e2ee existing session");

        expect(accessKeyFindMany).not.toHaveBeenCalled();
    });

    it("fails typed when layout one stores a non-canonical split owner envelope", async () => {
        const sessionFindFirst = vi.fn(async () => layoutOneSessionFixture({
            ownerMetadata: RETAINED_OWNER_CIPHERTEXT_FIXTURE,
        }));
        const accountFindUnique = vi.fn(async () => ({ settings: null, encryptionMode: "plain" }));
        const tx = {
            session: { findFirst: sessionFindFirst },
            account: { findUnique: accountFindUnique },
            accessKey: { findMany: vi.fn() },
        };

        await expect(validateExistingSessionAutomationTargetTx({
            tx: tx as any,
            accountId: "owner",
            targetType: "existing_session",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        })).rejects.toThrow("existing session target metadata privacy upgrade required");

        expect(sessionFindFirst).toHaveBeenCalledWith({
            where: {
                id: "session-1",
                accountId: "owner",
            },
            select: {
                id: true,
                encryptionMode: true,
                metadata: true,
                metadataBytes: true,
                metadataLayoutVersion: true,
                ownerMetadata: true,
            },
        });
        // The mode authority is a server-owned column; the owner ciphertext is
        // still never opened.
        expect(accountFindUnique).toHaveBeenCalledWith({
            where: { id: "owner" },
            select: { encryptionMode: true },
        });
    });

    it("fails typed for an unsupported future layout before shared metadata can grant resume authority", async () => {
        const sessionFindFirst = vi.fn(async () => ({
            id: "session-1",
            encryptionMode: "plain",
            metadata: JSON.stringify({
                flavor: "pi",
                piSessionId: "recipient-visible-id",
            }),
            metadataLayoutVersion: 2,
            ownerMetadata: "recipient-visible-owner-placeholder",
        }));
        const accountFindUnique = vi.fn(async () => ({ settings: null }));

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
                account: { findUnique: accountFindUnique },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        })).rejects.toThrow("existing session target metadata privacy upgrade required");

        expect(accountFindUnique).not.toHaveBeenCalled();
    });

    it("rejects a target Session that belongs to another Account before any correspondence check", async () => {
        const sessionFindFirst = vi.fn(async () => null);
        const accessKeyFindFirst = vi.fn();

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: sessionFindFirst },
                account: { findUnique: vi.fn(async () => ({ settings: null, encryptionMode: "plain" })) },
                accessKey: { findFirst: accessKeyFindFirst },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            strictExistingSessionId: "session-1",
        })).rejects.toThrow("existing session target does not exist");

        expect(accessKeyFindFirst).not.toHaveBeenCalled();
    });

    it("keeps layout-zero metadata resumability as the layout-zero decision", async () => {
        const accountFindUnique = vi.fn(async () => ({ settings: null }));
        const accessKeyFindFirst = vi.fn();

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: {
                    findFirst: vi.fn(async () => ({
                        id: "session-1",
                        encryptionMode: "plain",
                        metadata: JSON.stringify({
                            flavor: "pi",
                            piSessionId: "pi-session-1",
                        }),
                        metadataLayoutVersion: 0,
                        ownerMetadata: null,
                    })),
                },
                account: { findUnique: accountFindUnique },
                accessKey: { findFirst: accessKeyFindFirst },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        })).resolves.toBeUndefined();

        expect(accessKeyFindFirst).not.toHaveBeenCalled();
    });

    it.each(["own-definition", "other-definition"])("validates a layout-zero configured ACP target with runtime definition %s", async (runtimeDefinition) => {
        const backendId = "own-definition";
        const { flavor, runtimeDescriptorV1 } = buildConfiguredAcpAgentSelectionV1(runtimeDefinition);
        const validation = validateExistingSessionAutomationTargetTx({
            tx: {
                session: { findFirst: vi.fn(async () => ({
                    id: "session-1",
                    encryptionMode: "plain",
                    metadata: JSON.stringify({ flavor, runtimeDescriptorV1,
                        acpConfiguredBackendV1: buildAcpConfiguredBackendV1({ backendId, title: "Own Agent", updatedAt: 1 }),
                    }),
                    metadataLayoutVersion: 0,
                    ownerMetadata: null,
                })) },
                account: { findUnique: vi.fn(async () => ({ settings: null })) },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        });
        if (runtimeDefinition === backendId) await expect(validation).resolves.toBeUndefined();
        else await expect(validation).rejects.toThrow("existing session target is not resumable");
    });

    it("keeps the layout-zero non-resumable rejection", async () => {
        const accountFindUnique = vi.fn(async () => ({ settings: null }));

        await expect(validateExistingSessionAutomationTargetTx({
            tx: {
                session: {
                    findFirst: vi.fn(async () => ({
                        id: "session-1",
                        encryptionMode: "plain",
                        metadata: JSON.stringify({ flavor: "unsupported-agent" }),
                        metadataLayoutVersion: 0,
                        ownerMetadata: null,
                    })),
                },
                account: { findUnique: accountFindUnique },
                accessKey: { findFirst: vi.fn() },
            } as any,
            accountId: "owner",
            targetType: "existing_session",
            accountMode: "plain",
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { existingSessionId: "session-1" },
            }),
        })).rejects.toThrow("existing session target is not resumable");
    });
});
