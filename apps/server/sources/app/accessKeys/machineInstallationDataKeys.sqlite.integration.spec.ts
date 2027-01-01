import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { encodeCanonicalBase64Url } from "@happier-dev/protocol/machines/peer/mediation/strictBase64Url";
import { sealMachineInstallationKeySelfBindingV1, signMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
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
        const ed25519 = installationKeyPairFixture(new Uint8Array(32).fill(seedByte + 1)).publicKey;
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
            installationMlDsa65Pk: encodeCanonicalBase64Url(keys.ed25519),
            installationXWingPk: encodeCanonicalBase64Url(keys.xWing.publicKey),
        };
        const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
        await db.machine.create({ data: {
            id: machineId, accountId: account.id, installationId: keys.installationId,
            metadata: encodePlainMachineStoredContent({ host: "host", platform: "linux", happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            installationMlDsa65PublicKey: new Uint8Array(keys.ed25519), installationXWingPublicKey: new Uint8Array(keys.xWing.publicKey),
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
            installationMlDsa65PublicKey: new Uint8Array(replacement.ed25519),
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

    it("preserves the SELF installation key binding across E2EE writes and clears it on key replacement or Plain conversion", async () => {
        const { accountId, machineId } = await boundMachine();
        const key = await installation(4);
        const selfEnvelope = sealEncryptedDataKeyEnvelopeV1({
            suite: "self", purpose: "machine", contentRoot: recoverySecret, dataKey: machineKey, randomBytes,
        });
        const proof = Buffer.from(sealMachineInstallationKeySelfBindingV1({
            target: { homeId, accountId, machineId, installationId: key.installationId, installationMlDsa65PublicKey: key.ed25519,
                installationXWingPublicKey: key.xWing.publicKey },
            contentRoot: recoverySecret, randomBytes,
        }), "base64");
        const metadata = encodePlainMachineStoredContent({ host: "host", platform: "linux", happyCliVersion: "test",
            homeDir: "/home/test", happyHomeDir: "/home/test/.happier" });
        await db.machine.update({ where: { id: machineId }, data: {
            dataEncryptionKey: selfEnvelope, metadata: Buffer.from([1, 2, 3]).toString("base64"), installationKeySelfBindingV1: proof,
        } });
        const read = () => db.machine.findUniqueOrThrow({ where: { id: machineId } });
        const write = async (dataEncryptionKey: string, nextMetadata: string) => {
            const row = await read();
            const expected = { dataEncryptionKey: Buffer.from(row.dataEncryptionKey!).toString("base64"),
                metadataVersion: row.metadataVersion, daemonStateVersion: row.daemonStateVersion };
            expect(await inTx(tx => compareAndSwapMachineContentInTx({ tx, accountId, machineId, expected,
                next: { dataEncryptionKey, metadata: nextMetadata, daemonState: null } }))).toBe(true);
        };

        // Ordinary content updates do not own this identity proof.
        const initial = await read();
        await write(Buffer.from(selfEnvelope).toString("base64"), initial.metadata);
        expect(Buffer.from((await read()).installationKeySelfBindingV1 ?? [])).toEqual(proof);
        await write(MACHINE_PLAIN_DATA_KEY_MARKER, metadata);
        expect((await read()).installationKeySelfBindingV1).toBeNull();

        await db.machine.update({ where: { id: machineId }, data: {
            dataEncryptionKey: selfEnvelope, metadata: initial.metadata, installationKeySelfBindingV1: proof,
        } });
        const replacement = await installation(8);
        const row = await read();
        await inTx(tx => updateMachineInstallationIdentityInTx(tx, row, {
            installationId: replacement.installationId,
            installationMlDsa65PublicKey: new Uint8Array(replacement.ed25519),
        }));
        expect((await read()).installationKeySelfBindingV1).toBeNull();
    });

    it("delivers a Session key to an unsigned Full installation, but not its Machine key or to an unsigned Restricted one of an encrypted Account", async () => {
        const unbound = await boundMachine({ signed: false });
        const scope = { purpose: "session", sessionId: unbound.sessionId } as const;
        const envelope = (await unbound.seal(sessionKey, scope))!;
        const unboundBinding = { accountId: unbound.accountId, machineId: unbound.machineId, sessionId: unbound.sessionId };
        await expect(inTx(tx => setMachineInstallationDataKeyInTx(tx, { accountId: unbound.accountId, machineId: unbound.machineId,
            installationDataEncryptionKey: envelope }))).resolves.toEqual({ ok: false, reason: "machine-recipient-unavailable" });
        await db.machine.update({ where: { id: unbound.machineId }, data: { accessClass: "restricted" } });
        // An encrypted Account signs for its Restricted Machines; a plain one has no key to sign with (001d596f2fc).
        await db.account.update({ where: { id: unbound.accountId }, data: { encryptionMode: "e2ee" } });
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: unbound.machineId }, select: { installationId: true } });
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...unboundBinding, data: "nonce", machineEnvelope: envelope,
            admittedMachineInstallationId: installationId! })))
            .resolves.toEqual({ ok: false, reason: "machine-recipient-unavailable" });
        await db.account.update({ where: { id: unbound.accountId }, data: { encryptionMode: "plain" } });
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...unboundBinding, data: "nonce", machineEnvelope: envelope })))
            .resolves.toMatchObject({ ok: true });
        await db.accessKey.deleteMany({ where: unboundBinding });
        await db.machine.update({ where: { id: unbound.machineId }, data: { accessClass: "full" } });
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, { ...unboundBinding, data: "nonce", machineEnvelope: envelope })))
            .resolves.toMatchObject({ ok: true });

        const bound = await boundMachine();
        const other = await boundMachine();
        await expect(inTx(tx => setMachineInstallationDataKeyInTx(tx, { accountId: other.accountId, machineId: bound.machineId,
            installationDataEncryptionKey: envelope }))).resolves.toEqual({ ok: false, reason: "not-found" });

    });
});
