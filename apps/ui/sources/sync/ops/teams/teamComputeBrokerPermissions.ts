import {
    TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1,
    TeamComputeStartPermissionPreparationV1Schema, TeamComputeStartPermissionsResultV1Schema,
    type HomeComputeProviderV1,
} from '@happier-dev/protocol/machines/managed/homeComputeV1';

import type { InstalledBrokerJobAuthority, SelectedBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPersonPermissions } from '@/sync/ops/actions/actionBrokerSchedulePermission';

type Broker = Readonly<{
    post(path: string, value: unknown): Promise<unknown>;
    pin: Readonly<{ brokerId: string; wrappingKey: Readonly<{ keyId: string; publicKey: string }> }>;
}>;

export async function prepareTeamComputeStartPermissions(bound: Broker, authority: InstalledBrokerJobAuthority,
    input: Readonly<{ teamId: string; entry: SelectedBrokerEntry; newEntry?: true; replaceChangedMemberKeys?: boolean }>,
) {
    const { teamId, entry, newEntry, replaceChangedMemberKeys } = input;
    const providerId = entry.signedEntry.entry.entryId;
    const { recipients } = TeamComputeStartPermissionPreparationV1Schema.parse(
        await bound.post(TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1, {
            teamId, providerId, ...(newEntry ? { ownerSigningPublicKey: entry.signedEntry.entry.ownerSigningPublicKey } : {}),
        }));
    const permissions = recipients.flatMap(recipient => {
        const changesKey = recipient.previousSigningPublicKey !== undefined
            && recipient.previousSigningPublicKey !== recipient.signingPublicKey;
        if ((changesKey && (!replaceChangedMemberKeys || !recipient.previousPermission))
            || (recipient.current && !newEntry && !changesKey)) return [];
        return [{
            subject: { kind: 'person' as const, teamId, resourceId: providerId,
                accountId: recipient.accountId, signingPublicKey: recipient.signingPublicKey },
            computerStart: true as const,
            ...(changesKey ? { replaces: recipient.previousPermission } : {}),
        }];
    });
    const signed = await prepareInstalledBrokerPersonPermissions(authority, { ...bound.pin, entries: [entry] }, permissions);
    return signed?.map(item => item.enrollment) ?? null;
}

export async function offerTeamComputeStartPermissions(bound: Broker, authority: InstalledBrokerJobAuthority,
    target: Readonly<{ teamId: string; entry: HomeComputeProviderV1; replaceChangedMemberKeys?: boolean }>,
): Promise<boolean> {
    const { teamId, entry, replaceChangedMemberKeys } = target;
    if (!entry.broker || entry.broker.withdrawn || entry.broker.signedEntry.entry.accountId !== authority.accountId) return false;
    const permissions = await prepareTeamComputeStartPermissions(bound, authority, { teamId, entry: entry.broker, replaceChangedMemberKeys });
    if (!permissions) return false;
    if (permissions.length) TeamComputeStartPermissionsResultV1Schema.parse(
        await bound.post(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, { teamId, providerId: entry.id, entryDigest: entry.broker.entryDigest, permissions }));
    return true;
}
