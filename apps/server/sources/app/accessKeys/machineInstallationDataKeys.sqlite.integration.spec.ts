import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveEd25519KeyPair } from "@happier-dev/protocol/crypto/ed25519";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { encodeCanonicalBase64Url } from "@happier-dev/protocol/machines/peer/mediation/strictBase64Url";
import { signMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import {
    openMachineInstallationDataKeyEnvelopeV1,
    sealMachineInstallationDataKeyEnvelopeV1,
    type MachineInstallationDataKeyScopeV1,
} from "@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { updateMachineInstallationIdentityInTx } from "@/app/machines/installationIdentityUpdate";
import { compareAndSwapMachineContentInTx } from "@/app/machines/compareAndSwapMachineContentInTx";
import { readMachineInstallationDataKeyInTx, setMachineInstallationDataKeyInTx } from "@/app/machines/machineInstallationDataKey";
import {
    createSessionMachineAccessKeyInTx,
    readSessionMachineAccessKeyInTx,
    setSessionMachineEnvelopeInTx,
} from "./sessionMachineAccessKeyMutations";

// The PQC writer switch is a release constant; this seam fixes it per test.
const writerSeam = vi.hoisted(() => ({ enabled: true }));
vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({
    get pqcWriterActivationEnabled() { return writerSeam.enabled; },
}));

let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).map(() => (counter++ * 37 + 11) & 0xff);
const recoverySecret = new Uint8Array(32).fill(1);
const sessionKey = new Uint8Array(32).fill(9);
const machineKey = new Uint8Array(32).fill(6);

describe("Machine installation data keys (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let homeId: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-installation-data-keys-",
            initAuth: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
        homeId = await getOrCreateServerIdentityId();
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        writerSeam.enabled = true;
        await harness.resetDbTables([
            () => db.accessKey.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function installation(seedByte: number) {
        const xWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(seedByte));
        const ed25519 = deriveEd25519KeyPair(new Uint8Array(32).fill(seedByte + 1)).publicKey;
        return { xWing, ed25519, installationId: `installation-${seedByte}` };
    }

    async function boundMachine(options: Readonly<{ signed: boolean }> = { signed: true }) {
        const account = await db.account.create({ data: { publicKey: `account-${counter++}`, encryptionMode: "plain" }, select: { id: true } });
        const session = await db.session.create({ data: { accountId: account.id, tag: "t", encryptionMode: "plain", metadata: "{}" }, select: { id: true } });
        const keys = await installation(4);
        const machineId = `machine-${counter++}`;
        const accountMlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
        const expected: MachineInstallationBindingPayloadV1 = {
            v: 1, homeId, accountId: account.id, machineId, installationId: keys.installationId,
            installationEd25519Pk: encodeCanonicalBase64Url(keys.ed25519),
            installationXWingPk: encodeCanonicalBase64Url(keys.xWing.publicKey),
        };
        const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
        await db.machine.create({ data: {
            id: machineId, accountId: account.id, installationId: keys.installationId,
            metadata: encodePlainMachineStoredContent({ host: "host", platform: "linux", happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            installationPublicKey: new Uint8Array(keys.ed25519), installationXWingPublicKey: new Uint8Array(keys.xWing.publicKey),
            ...(options.signed ? { installationBinding: binding! } : {}),
        } });
        const seal = (dataKey: Uint8Array, scope: MachineInstallationDataKeyScopeV1) =>
            sealMachineInstallationDataKeyEnvelopeV1({ dataKey, binding, expected, accountMlDsa65Pk, scope, randomBytes });
        const open = (envelope: Uint8Array, scope: MachineInstallationDataKeyScopeV1) => openMachineInstallationDataKeyEnvelopeV1({
            envelope, scope, installationXWing: keys.xWing,
            recipient: { homeId, accountId: account.id, machineId, installationId: keys.installationId },
        });
        return { accountId: account.id, sessionId: session.id, machineId, seal, open };
    }

    it("stores a Session key sealed to the bound installation, which opens only on that Machine", async () => {
        const m = await boundMachine();
        const binding = { accountId: m.accountId, machineId: m.machineId, sessionId: m.sessionId };
        const scope = { purpose: "session", sessionId: m.sessionId } as const;
        const machineEnvelope = (await m.seal(sessionKey, scope))!;

        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...binding, data: "nonce", machineEnvelope })))
            .resolves.toMatchObject({ ok: true, created: true });
        const stored = await inTx(tx => readSessionMachineAccessKeyInTx(tx, binding));
        expect(await m.open(stored!.machineEnvelope!, scope)).toEqual(sessionKey);

        // Set once per installation: a working envelope cannot be replaced.
        const replacementEnvelope = (await m.seal(machineKey, scope))!;
        await expect(inTx(tx => setSessionMachineEnvelopeInTx(tx, { ...binding, machineEnvelope: replacementEnvelope })))
            .resolves.toEqual({ ok: false, reason: "already-set" });
    });

    it("re-delivers to an existing binding and clears both keys when the installation recipient changes", async () => {
        const m = await boundMachine();
        const binding = { accountId: m.accountId, machineId: m.machineId, sessionId: m.sessionId };
        const scope = { purpose: "session", sessionId: m.sessionId } as const;
        await inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...binding, data: "nonce" }));
        const machineEnvelope = (await m.seal(sessionKey, scope))!;
        const installationDataEncryptionKey = (await m.seal(machineKey, { purpose: "machine" }))!;
        await expect(inTx(tx => setSessionMachineEnvelopeInTx(tx, { ...binding, machineEnvelope })))
            .resolves.toEqual({ ok: true });
        await expect(inTx(tx => setMachineInstallationDataKeyInTx(tx, { accountId: m.accountId, machineId: m.machineId,
            installationDataEncryptionKey }))).resolves.toEqual({ ok: true });
        const machineRead = await inTx(tx => readMachineInstallationDataKeyInTx(tx, { accountId: m.accountId, machineId: m.machineId }));
        expect(machineRead.ok && await m.open(machineRead.installationDataEncryptionKey!, { purpose: "machine" })).toEqual(machineKey);

        const replacement = await installation(8);
        const machine = await db.machine.findUniqueOrThrow({ where: { id: m.machineId } });
        await inTx(tx => updateMachineInstallationIdentityInTx(tx, machine, {
            installationId: replacement.installationId,
            installationPublicKey: new Uint8Array(replacement.ed25519),
            installationXWingPublicKey: new Uint8Array(replacement.xWing.publicKey),
            installationBinding: null,
        }));

        expect((await inTx(tx => readSessionMachineAccessKeyInTx(tx, binding)))?.machineEnvelope).toBeNull();
        await expect(inTx(tx => readMachineInstallationDataKeyInTx(tx, { accountId: m.accountId, machineId: m.machineId })))
            .resolves.toEqual({ ok: true, installationDataEncryptionKey: null });
    });

    it("keeps the installation copy across content writes and clears it when the Machine data key changes", async () => {
        const m = await boundMachine();
        const machineKeyRef = { accountId: m.accountId, machineId: m.machineId };
        const installationDataEncryptionKey = (await m.seal(machineKey, { purpose: "machine" }))!;
        await inTx(tx => setMachineInstallationDataKeyInTx(tx, { ...machineKeyRef, installationDataEncryptionKey }));
        const write = async (dataEncryptionKey: string) => {
            const row = await db.machine.findUniqueOrThrow({ where: { id: m.machineId } });
            const expected = { dataEncryptionKey: Buffer.from(row.dataEncryptionKey!).toString("base64"),
                metadataVersion: row.metadataVersion, daemonStateVersion: row.daemonStateVersion };
            expect(await inTx(tx => compareAndSwapMachineContentInTx({ tx, ...machineKeyRef, expected,
                next: { metadata: row.metadata, daemonState: row.daemonState, dataEncryptionKey } }))).toBe(true);
            return inTx(tx => readMachineInstallationDataKeyInTx(tx, machineKeyRef));
        };

        const current = Buffer.from((await db.machine.findUniqueOrThrow({ where: { id: m.machineId } })).dataEncryptionKey!).toString("base64");
        expect(await write(current)).toMatchObject({ ok: true, installationDataEncryptionKey: expect.any(Uint8Array) });
        expect(await write(Buffer.from(new Uint8Array(73).fill(1)).toString("base64")))
            .toEqual({ ok: true, installationDataEncryptionKey: null });
    });

    it("refuses installation envelopes without a signed binding, for a foreign Account, or while the writer switch is off", async () => {
        const unbound = await boundMachine({ signed: false });
        const scope = { purpose: "session", sessionId: unbound.sessionId } as const;
        const envelope = (await unbound.seal(sessionKey, scope))!;
        const unboundBinding = { accountId: unbound.accountId, machineId: unbound.machineId, sessionId: unbound.sessionId };
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...unboundBinding, data: "nonce", machineEnvelope: envelope })))
            .resolves.toEqual({ ok: false, reason: "machine-recipient-unavailable" });

        const bound = await boundMachine();
        const other = await boundMachine();
        await expect(inTx(tx => setMachineInstallationDataKeyInTx(tx, { accountId: other.accountId, machineId: bound.machineId,
            installationDataEncryptionKey: envelope }))).resolves.toEqual({ ok: false, reason: "not-found" });

        const boundEnvelope = (await bound.seal(sessionKey, { purpose: "session", sessionId: bound.sessionId }))!;
        writerSeam.enabled = false;
        const boundBinding = { accountId: bound.accountId, machineId: bound.machineId, sessionId: bound.sessionId };
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...boundBinding, data: "nonce", machineEnvelope: boundEnvelope })))
            .resolves.toEqual({ ok: false, reason: "machine-recipient-unavailable" });
    });
});
