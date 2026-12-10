import { describe, expect, it, vi } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { MachineMetadataSchema, type Machine, type MachineMetadata } from "../types";
import { createMachineContentCodec } from "./machineStoredContent";
import { createMachineDaemonStatePublication } from "./machineDaemonStatePublication";
import { publishMachineMetadataOnce, publishMachineMetadataUpdate } from "./machineMetadataPublication";
import { createMachineMetadataFieldPort } from "./machineMetadataField";

function baseMetadata(): MachineMetadata {
    return MachineMetadataSchema.parse({
        host: "slim-ack-host",
        platform: "linux",
        happyCliVersion: "0.3.0",
        homeDir: "/home/slim",
        happyHomeDir: "/home/slim/.happier",
    });
}

describe("P2: CLI machine publishers with version-only slim success ACKs", () => {
    it.each(["plain", "e2ee"] as const)(
        "machineDaemonStatePublication accepts slim { result: success, version } ACK (%s), skips redundant decrypts, and recovers on version-mismatch",
        async (mode) => {
            const machine: Machine = mode === "plain"
                ? {
                    id: "m-state",
                    encryptionMode: "plain",
                    metadata: baseMetadata(),
                    metadataVersion: 0,
                    daemonState: { status: "running", pid: 10 },
                    daemonStateVersion: 0,
                    keyBasis: { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 0, daemonStateVersion: 0 },
                }
                : {
                    id: "m-state-e2ee",
                    encryptionKey: new Uint8Array(32).fill(7),
                    encryptionVariant: "legacy",
                    metadata: baseMetadata(),
                    metadataVersion: 0,
                    daemonState: { status: "running", pid: 10 },
                    daemonStateVersion: 0,
                    keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 },
                };
            const baseCodec = createMachineContentCodec(machine);
            const decodeSpy = vi.fn(baseCodec.decodeStored);
            const codec = { ...baseCodec, decodeStored: decodeSpy } as typeof baseCodec;
            const emitted: Array<{ event: string; payload: unknown }> = [];
            let conflictOnce = false;
            const acknowledged = vi.fn();
            const synchronized = vi.fn(async () => {});

            const publish = createMachineDaemonStatePublication({
                getMachine: () => machine,
                shouldSuppress: () => false,
                prepareWrite: async () => ({
                    codec,
                    expectedDataEncryptionKey: mode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : null,
                    isCurrent: () => true,
                    socket: {
                        emitWithAck: async (event, payload) => {
                            emitted.push({ event, payload });
                            if (conflictOnce) {
                                conflictOnce = false;
                                return {
                                    result: "version-mismatch",
                                    version: 2,
                                    daemonState: baseCodec.encodeStored({ status: "running", pid: 99, httpPort: 7777 }),
                                };
                            }
                            return { result: "success", version: payload.expectedVersion + 1 };
                        },
                    },
                }),
                retireAndRefreshContent: async () => {},
                needsPersistedIrohEndpointWithdrawal: () => false,
                acknowledgeDaemonStatePublication: acknowledged,
                discardUnverifiedIrohEndpoint: (state) => state,
                synchronizeIrohMachineEndpointAuthority: synchronized,
            });

            // 1. Real change settles cleanly on version-only ACK without re-decoding payload.
            await expect(publish((state) => ({ ...state!, pid: 42, httpPort: undefined }))).resolves.toBe("published");
            expect(emitted).toHaveLength(1);
            expect(machine.daemonStateVersion).toBe(1);
            expect(machine.daemonState).toEqual({ status: "running", pid: 42 });
            expect("httpPort" in (machine.daemonState ?? {})).toBe(false);
            expect(machine.keyBasis?.daemonStateVersion).toBe(1);
            expect(decodeSpy).toHaveBeenCalledTimes(0);
            expect(acknowledged).toHaveBeenCalledTimes(1);
            expect(synchronized).toHaveBeenCalledTimes(1);

            // 2. Identical content (including explicit undefined optional keys) publishes 0 frames.
            await expect(publish((state) => ({ ...state!, pid: 42, shutdownSource: undefined }))).resolves.toBe("unchanged");
            expect(emitted).toHaveLength(1);

            // 3. Version-mismatch decodes authoritative server state, rebases, and settles on slim ACK.
            conflictOnce = true;
            await expect(publish((state) => ({ ...state!, pid: 100 }))).resolves.toBe("published");
            expect(emitted).toHaveLength(3);
            expect(decodeSpy).toHaveBeenCalledTimes(1);
            expect(machine.daemonStateVersion).toBe(3);
            expect(machine.daemonState).toEqual({ status: "running", pid: 100, httpPort: 7777 });
        },
    );

    it.each(["plain", "e2ee"] as const)(
        "machineMetadataPublication accepts slim { result: success, version } ACK (%s), skips redundant decrypts, and recovers on version-mismatch",
        async (mode) => {
            const initial = baseMetadata();
            const machine: Machine = mode === "plain"
                ? {
                    id: "m-meta",
                    encryptionMode: "plain",
                    metadata: initial,
                    metadataVersion: 0,
                    daemonState: null,
                    daemonStateVersion: 0,
                    keyBasis: { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 0, daemonStateVersion: 0 },
                }
                : {
                    id: "m-meta-e2ee",
                    encryptionKey: new Uint8Array(32).fill(9),
                    encryptionVariant: "legacy",
                    metadata: initial,
                    metadataVersion: 0,
                    daemonState: null,
                    daemonStateVersion: 0,
                    keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 },
                };
            const baseCodec = createMachineContentCodec(machine);
            const decodeSpy = vi.fn(baseCodec.decodeStored);
            const codec = { ...baseCodec, decodeStored: decodeSpy } as typeof baseCodec;
            const emitted: Array<{ event: string; payload: unknown }> = [];
            const notified = vi.fn();
            let conflictOnce = false;

            const publishOnce = (input: Parameters<typeof publishMachineMetadataOnce>[1]) =>
                publishMachineMetadataOnce({
                    getMachine: () => machine,
                    socket: {
                        emitWithAck: async (event, payload) => {
                            emitted.push({ event, payload });
                            if (conflictOnce) {
                                conflictOnce = false;
                                return {
                                    result: "version-mismatch",
                                    version: 2,
                                    metadata: baseCodec.encodeStored({ ...initial, host: "remote-host", displayName: "Remote" }),
                                };
                            }
                            return { result: "success", version: payload.expectedVersion + 1 };
                        },
                    },
                    codec,
                    expectedDataEncryptionKey: mode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : null,
                    isContentCurrent: () => true,
                    retireAndRefreshContent: async () => {},
                    notifyMetadataChanged: notified,
                }, input);

            const update = (handler: (m: MachineMetadata | null) => MachineMetadata) =>
                publishMachineMetadataUpdate({
                    getMachine: () => machine,
                    shouldSuppress: () => false,
                    prepareWrite: async () => {},
                    publishAttempt: publishOnce,
                }, handler);

            // 1. Real change succeeds on slim ACK without re-decoding payload.
            await expect(update((m) => ({ ...m!, displayName: "Slim Host", username: undefined }))).resolves.toBe("published");
            expect(emitted).toHaveLength(1);
            expect(machine.metadataVersion).toBe(1);
            expect(machine.metadata?.displayName).toBe("Slim Host");
            expect("username" in (machine.metadata ?? {})).toBe(false);
            expect(machine.keyBasis?.metadataVersion).toBe(1);
            expect(decodeSpy).toHaveBeenCalledTimes(0);
            expect(notified).toHaveBeenCalledTimes(1);

            // 2. Equivalent metadata with undefined optional key does not publish a duplicate frame.
            await expect(update((m) => ({ ...m!, displayName: "Slim Host", arch: undefined }))).resolves.toBe("unchanged");
            expect(emitted).toHaveLength(1);

            // 3. Version-mismatch decodes authoritative server metadata, rebases, and settles on slim ACK.
            conflictOnce = true;
            await expect(update((m) => ({ ...m!, displayName: "After Conflict" }))).resolves.toBe("published");
            expect(emitted).toHaveLength(3);
            expect(decodeSpy).toHaveBeenCalledTimes(1);
            expect(machine.metadataVersion).toBe(3);
            expect(machine.metadata?.host).toBe("remote-host");
            expect(machine.metadata?.displayName).toBe("After Conflict");
        },
    );

    it("machineMetadataField port accepts slim { result: success, version } ACK in E2EE mode", async () => {
        const machine: Machine = {
            id: "m-field-e2ee",
            encryptionKey: new Uint8Array(32).fill(11),
            encryptionVariant: "legacy",
            metadata: baseMetadata(),
            metadataVersion: 5,
            daemonState: null,
            daemonStateVersion: 0,
        };
        const port = createMachineMetadataFieldPort({
            machineId: machine.id,
            readMachine: async () => machine,
            updateMetadata: async (request) => ({ result: "success", version: request.expectedVersion + 1 }),
        });

        const snapshot = await port.read();
        expect(snapshot.status).toBe("ready");
        if (snapshot.status !== "ready") throw new Error("expected ready");
        const applied = await port.compareAndSwap({
            metadata: { ...snapshot.metadata, displayName: "Field Updated" },
            expectedMetadataVersion: 5,
        });
        expect(applied).toMatchObject({
            status: "applied",
            metadataVersion: 6,
            metadata: expect.objectContaining({ displayName: "Field Updated" }),
        });
    });
});
