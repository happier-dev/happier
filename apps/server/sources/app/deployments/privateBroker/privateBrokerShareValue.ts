import { randomBytes } from 'node:crypto';

import { isBrokerTypedAccountModeV1 } from '@/app/deployments/privateBroker/privateBrokerTypedAccountMode';
import type { BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    createTeamCredentialDirectMaterialOtherV1,
    type TeamCredentialBrokerShareValueInputV1,
    TeamCredentialBrokerShareValueResultV1Schema,
} from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { brokerEntrySecret, openBrokerStoredEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import { readPrivateBrokerValueRecipientKeys } from './privateBrokerPermissions';
import type { BrokerPinnedEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerUnavailable } from './runPrivateBrokerOperation';

// Entry secret maps admit only text and explicit unset fields. Direct snapshots omit unset fields.
function presentSecretValues(fields: Readonly<Record<string, string | null>>): Record<string, string> {
    return Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== null));
}

export async function readPrivateBrokerShareValue(
    store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: BrokerEntryKeyring & Readonly<{ restoredAt?: number }>,
    { requester, homeId, brokerId }: BrokerPressV1,
    row: BrokerPinnedEntryRow,
    { sourceMember, recipients, ...binding }: TeamCredentialBrokerShareValueInputV1,
) {
    if (sourceMember.kind !== 'connected_account') return brokerUnavailable();
    const { scope } = row;
    if (!('service' in scope.ref) || !sameQualifiedConnectedAccountRef(scope.ref,
        { service: sourceMember.service, accountId: sourceMember.connectedAccountId })
        || scope.destination !== null || row.oauth_completed || row.reauth_required
        || !isBrokerTypedAccountModeV1(scope.ref.service, scope.authenticationModeId)) return brokerUnavailable();

    try {
        const admission = await readPrivateBrokerValueRecipientKeys(store, {
            ...binding, homeId, brokerId, ownerAccountId: requester.accountId,
            entryDigest: row.pinned_digest, restoredAt: settings.restoredAt, ownerSigningPublicKey: scope.ownerSigningPublicKey,
            recipients: recipients.map(({ accountId, permissionRef, signedXWingRecipient }) => ({
                accountId, ...(permissionRef ? { permissionRef } : {}), signingPublicKey: signedXWingRecipient.binding.mlDsa65Pk,
            })),
        });
        if (!admission.ok) return admission;
        const verified = await Promise.all(recipients.map(async proof =>
            proof.valueOnly || admission.keys.get(proof.accountId) === proof.signedXWingRecipient.binding.mlDsa65Pk
                ? resolveVerifiedResourceRecipientV1({ ...proof, homeId })
                : null));
        if (verified.some(recipient => recipient === null)) return brokerUnavailable();
        const secrets = await openBrokerStoredEntrySecret(settings, scope, row.envelope, brokerEntrySecret);
        if (!secrets) return brokerUnavailable();

        if (Object.values(scope.settings).some(value => typeof value !== 'string')) return brokerUnavailable();
        const credential = { v: 1 as const, values: presentSecretValues(secrets.credentialValues) };
        const secretValues = presentSecretValues(secrets.configurationValues);
        const configuration = Object.keys(scope.settings).length || Object.keys(secretValues).length
            ? { values: scope.settings, secretValues } : null;
        const kem = await loadXWingDraft11();
        const result = TeamCredentialBrokerShareValueResultV1Schema.parse({
            recipients: verified.flatMap(recipient => recipient ? [{
                accountId: recipient.recipientAccountId,
                stored: createTeamCredentialDirectMaterialOtherV1({
                    kem, randomBytes, recipientPublicKey: recipient.publicKey,
                    payload: {
                        ...binding, v: 1, domain: 'happier.team-credential-direct-material',
                        homeServerIdentityId: homeId, recipientAccountId: recipient.recipientAccountId, sourceMember,
                        material: { kind: 'qualified_connected_account', authenticationModeId: scope.authenticationModeId,
                            credential, configuration },
                    },
                }),
            }] : []),
        });
        return { ok: true as const, result };
    } catch {
        return brokerUnavailable();
    }
}
