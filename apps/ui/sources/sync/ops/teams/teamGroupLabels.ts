import type { TeamGroupNameProjectionV1, TeamGroupV1 } from '@happier-dev/protocol/teams';
import { teamGroupLabelBinding } from '@happier-dev/protocol/teams/groupLabel';
export { teamGroupLabelBinding } from '@happier-dev/protocol/teams/groupLabel';
import type {
    PrivateLabelReadPolicyV1,
    PrivateLabelReadV1,
    PrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';

import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';

type PrivateLabelOpener = Pick<ReturnType<typeof createPrivateLabelClient>, 'open'>;
type PrivateLabelSealer = Pick<ReturnType<typeof createPrivateLabelClient>, 'sealMany'>;

// A Group's admitted stored arm, not the viewing Account's current mode,
// decides whether a recipient projection may be opened.
export const TEAM_GROUP_LABEL_READ_POLICY = { kind: 'team-resource' } as const satisfies PrivateLabelReadPolicyV1;

export function teamGroupNameBinding(groupId: string) {
    return teamGroupLabelBinding(groupId, 'name');
}

/**
 * Opens exactly the recipient-safe Group projection through the one private-label
 * client. Callers receive no fallback text when the reader has no valid envelope.
 */
export async function openTeamGroupName(params: Readonly<{
    client: PrivateLabelOpener;
    group: TeamGroupV1;
    signal?: AbortSignal;
}>): Promise<string | null> {
    return await openTeamGroupNameProjection({
        client: params.client,
        groupId: params.group.id,
        name: params.group.name,
        signal: params.signal,
    });
}

/** Opens any authorized Group-name projection through the one label client. */
export async function openTeamGroupNameProjection(params: Readonly<{
    client: PrivateLabelOpener;
    groupId: string;
    name: TeamGroupNameProjectionV1;
    signal?: AbortSignal;
}>): Promise<string | null> {
    if (params.name.kind !== 'available') return null;
    return await openTeamGroupLabelProjection({ ...params, label: params.name.label, field: 'name' });
}

export async function openTeamGroupLabelProjection(params: Readonly<{
    client: PrivateLabelOpener;
    groupId: string;
    field: 'name' | 'description';
    label: PrivateLabelReadV1;
    signal?: AbortSignal;
}>): Promise<string | null> {
    return await params.client.open({
        binding: teamGroupLabelBinding(params.groupId, params.field),
        label: params.label,
        readPolicy: TEAM_GROUP_LABEL_READ_POLICY,
        signal: params.signal,
    });
}

/** Both create fields have the same Team audience and distinct field bindings. */
export async function sealTeamGroupCreateLabels(params: Readonly<{
    client: PrivateLabelSealer;
    teamId: string;
    groupId: string;
    name: string;
    description: string | null;
}>): Promise<Readonly<{ sealedName: PrivateLabelStoredV1; sealedDescription: PrivateLabelStoredV1 | null }> | null> {
    const { client, teamId, groupId, name, description } = params;
    const labels = [{ binding: teamGroupLabelBinding(groupId, 'name'), value: name }];
    if (description !== null) labels.push({ binding: teamGroupLabelBinding(groupId, 'description'), value: description });
    const sealed = await client.sealMany({ owner: { kind: 'team', teamId }, labels });
    const [sealedName, sealedDescription = null] = sealed ?? [];
    return sealedName && (description === null || sealedDescription)
        ? { sealedName, sealedDescription }
        : null;
}
