import {
    BrokerEntrySuccessV1Schema, BrokerScopedEntryWithSignerV1Schema, HOME_BROKER_ENTRIES_PATH_V1, type BrokerScopedEntryV1, type BrokerScopedOwnerV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BrokerPermissionEnrollmentSuccessV1Schema, BrokerScopedPermissionV1Schema, computeBrokerPermissionDigestV1,
    createBrokerPermissionSigningInputV1, HOME_BROKER_PERMISSIONS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import {
    prepareInstalledScopedBrokerEntry, withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority,
} from '@/sync/ops/actions/actionAccountAutomationArming';

import { connectedAccountBrokerFailure, type bindUiBrokerAccount } from './connectedAccountBroker';

export type BoundBroker = Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker'];
type ScopedEntryInput = Parameters<typeof prepareInstalledScopedBrokerEntry>[1];

/** Keep one Home or Team credential in the private credential service. */
export async function enrollScopedBrokerEntry(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    input: Pick<ScopedEntryInput, 'secret'> & Readonly<{ entry: Omit<ScopedEntryInput['entry'], 'entryId' | 'entryVersion'> }>) {
    const prepared = await prepareInstalledScopedBrokerEntry(authority, {
        ...broker.pin, entry: { entryId: randomUUID(), entryVersion: 1, ...input.entry }, secret: input.secret,
    });
    if (!prepared) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const answer = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
    if (!answer.success || answer.data.entryDigest !== prepared.entryDigest) return connectedAccountBrokerFailure('invalid_action_output');
    return prepared;
}

/** The entry a reference leads to now. A replaced credential keeps its references, and only the live one can be replaced. */
export async function readScopedBrokerEntryDigest(broker: BoundBroker, owner: BrokerScopedOwnerV1, entryDigest: string) {
    const { homeId, brokerId } = broker.pin;
    const answer = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, {
        read: { v: 1, homeId, brokerId, owner, entryDigest },
    }));
    if (!answer.success) return connectedAccountBrokerFailure('invalid_action_output');
    return answer.data.entryDigest;
}

/** Read the live replacement digest if this device holds the entry's signing key. */
export async function readOwnedScopedBrokerReplacementDigest(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    owner: BrokerScopedOwnerV1, entryDigest: string) {
    const signingPublicKey = await withInstalledBrokerJobSigningSeed(authority, true,
        async (_homeId, seed) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'));
    if (!signingPublicKey) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const { homeId, brokerId } = broker.pin;
    const answer = BrokerScopedEntryWithSignerV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, {
        read: { v: 1, homeId, brokerId, owner, entryDigest }, includeSigner: true,
    }));
    if (!answer.success) return connectedAccountBrokerFailure('invalid_action_output');
    return answer.data.signingPublicKey === signingPublicKey ? answer.data.entryDigest : undefined;
}

/** Let the Home use exactly these Actions of the entry without another signature. */
export async function grantScopedBrokerPermission(broker: BoundBroker, authority: InstalledBrokerJobAuthority,
    entry: BrokerScopedEntryV1, entryDigest: string, actions: readonly string[],
) {
    const { homeId, brokerId } = broker.pin;
    const permission = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
        const signingPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        if (signingPublicKey !== entry.ownerSigningPublicKey) return null;
        const scopedPermission = BrokerScopedPermissionV1Schema.parse({
            v: 1, homeId, brokerId, owner: entry.owner, permissionId: randomUUID(), entryDigest,
            signingPublicKey, actions: [...actions],
        });
        const signature = encodeBase64(await signAccountMlDsa65(
            createBrokerPermissionSigningInputV1(scopedPermission), seed, getRandomBytes,
        ), 'base64url');
        return { scopedPermission, signature };
    });
    if (!permission) return connectedAccountBrokerFailure('broker_signer_unavailable');
    const { permissionId } = permission.scopedPermission;
    const permissionDigest = computeBrokerPermissionDigestV1(permission.scopedPermission);
    const granted = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(await broker.post(HOME_BROKER_PERMISSIONS_PATH_V1, permission));
    if (!granted.success || granted.data.permissionId !== permissionId || granted.data.permissionDigest !== permissionDigest) {
        return connectedAccountBrokerFailure('invalid_action_output');
    }
    return { permissionId, permissionDigest };
}
