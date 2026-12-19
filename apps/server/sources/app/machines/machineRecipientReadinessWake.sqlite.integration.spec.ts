import { randomBytes, randomUUID } from 'node:crypto';
import { encodeHex } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { admitAccountPqEnrollmentInTx } from '@/app/encryption/accountContentKeyAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const encode = (value: Uint8Array) => Buffer.from(value).toString('base64url');

/** A member whose E2EE Account still has only its original (classic) keys, as older Accounts do. */
async function createClassicE2eeAccount() {
    const recoverySecret = randomBytes(32);
    const incumbent = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({ data: {
        publicKey: encodeHex(new Uint8Array(incumbent.publicKey)), encryptionMode: 'e2ee',
        contentPublicKey: Buffer.from(content.publicKey),
        contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
            accountSigningSecretKey: incumbent.secretKey, contentPublicKey: content.publicKey,
        })),
    } });
    return { account, recoverySecret, incumbent };
}

/** The member's own client upgrades the Account through the existing enrollment owner, signed by its classic key. */
async function enrollPq(member: Awaited<ReturnType<typeof createClassicE2eeAccount>>) {
    const homeId = await getOrCreateServerIdentityId();
    const prepared = await inTx(tx => admitAccountPqEnrollmentInTx(tx, member.account.id, { operation: 'prepare_pq_enrollment' }));
    if (prepared.status !== 'ready') throw new Error(`Expected enrollment preparation, got ${prepared.status}`);
    const signingSeed = deriveAccountSigningSeedV2(member.recoverySecret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(member.recoverySecret)));
    const binding = { v: 1 as const, homeId, accountId: member.account.id, ed25519Pk: prepared.ed25519Pk,
        predecessorInstallations: prepared.predecessorInstallations,
        mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encode(recipient.publicKey) };
    const enrolled = await inTx(async tx => admitAccountPqEnrollmentInTx(tx, member.account.id, {
        operation: 'enroll_pq', mlDsa65Pk: binding.mlDsa65Pk, xWingDraft11Pk: binding.xWingDraft11Pk,
        incumbentSignature: encode(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), member.incumbent.secretKey)),
        possessionSignature: encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes)),
    }));
    if (enrolled.status !== 'enrolled') throw new Error(`Expected enrollment, got ${enrolled.status}`);
}

async function createMachine(accountId: string) {
    return db.machine.create({ data: { id: randomUUID(), accountId, active: true,
        metadata: encodePlainMachineStoredContent({ host: 'shared', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/shared', happyHomeDir: '/home/shared/.happier' }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
    } });
}

const readRecipientWorkWake = (accountId: string, machineId: string) => db.accountChange.findFirst({
    where: { accountId, kind: MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1, entityId: machineId }, select: { cursor: true },
});

describe('Machine recipient readiness after a member upgrades their Account key', () => {
    let harness: LightSqliteHarness | undefined;
    beforeAll(async () => { harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-machine-recipient-readiness-', initAuth: false, initEncrypt: false, initFiles: false,
    }); }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("wakes the owner of a Machine shared with a classic member when that member's Account becomes post-quantum", async () => {
        const holder = await db.account.create({ data: { publicKey: `holder-${randomUUID()}`, encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: `stranger-${randomUUID()}`, encryptionMode: 'plain' } });
        const member = await createClassicE2eeAccount();
        const shared = await createMachine(holder.id);
        const notShared = await createMachine(stranger.id);
        await db.machineGrant.create({ data: { machineId: shared.id, accountId: member.account.id, principalKind: 'account',
            accessLevel: 'view', createdByAccountId: holder.id } });
        expect(await readRecipientWorkWake(holder.id, shared.id)).toBeNull();

        await enrollPq(member);

        // The holder's daemon prepares recipient keys for every Machine named by this change kind.
        await vi.waitFor(async () => expect(await readRecipientWorkWake(holder.id, shared.id)).not.toBeNull(), { timeout: 10_000 });
        expect(await readRecipientWorkWake(stranger.id, notShared.id)).toBeNull();
    }, 60_000);
});
