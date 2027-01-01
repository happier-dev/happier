import * as React from 'react';
import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { HomeAccountDetailV1AnswerSchema } from '@happier-dev/protocol/home/governance';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { readSharePrincipalNames, SharePrincipalNamesContext, useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { getTeamMember } from '@/sync/ops/teams/teamMemberOperations';
import { getTeamSnapshot } from '@/sync/store/teams/teamsSnapshots';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';

function approvalPrincipal(reference: ApprovalActionReference | undefined): PrincipalRefV1 | null {
    if (reference?.kind === 'account') return { kind: 'account', accountId: reference.id };
    if (reference?.kind === 'team') return { kind: 'team', teamId: reference.id };
    if (reference?.kind === 'teamModel' && reference.teamId !== null) return { kind: 'team', teamId: reference.teamId };
    if (reference?.kind === 'group') return { kind: 'group', teamId: reference.teamId, groupId: reference.id };
    return null;
}

/** Display and immediate consent read each principal from its authorized source. */
export async function readApprovalPrincipalName(reference: ApprovalActionReference | undefined, scope: ServerAccountScope,
    signal?: AbortSignal, isCurrent?: () => boolean): Promise<string | null> {
    if (reference?.kind === 'homeAccount') {
        // An approval label uses the directory read, without starting another Action approval.
        const { method, path, body } = bindHomeDomainActionHttpRequestV1('home.accounts.get', { accountId: reference.id });
        const account = await requestHomeDomain({
            scope, method, path, input: body, schema: HomeAccountDetailV1AnswerSchema, effect: 'read',
            ...(signal ? { signal } : {}),
        });
        if (!account.ok || signal?.aborted || isCurrent?.() === false) return null;
        // The person was read: without a name of their own, the whole ID is what tells them apart.
        return formatAccountDisplayName(account.value.profile) ?? account.value.accountId;
    }
    if (reference?.kind === 'teamMembership') {
        const member = await getTeamMember({ scope, address: { serverId: scope.serverId, teamId: reference.teamId },
            membershipId: reference.id, signal });
        if (member.kind !== 'succeeded' || signal?.aborted || isCurrent?.() === false) return null;
        return formatAccountDisplayName(member.value.account) ?? member.value.accountId;
    }
    const subject = approvalPrincipal(reference);
    if (!subject) return null;
    // An optional name never grants access; an unavailable identity keeps the approval's exact literal.
    const names = await readSharePrincipalNames([subject], scope, signal, isCurrent);
    const name = names.get(sharePrincipalKey(subject));
    if (name || reference?.kind !== 'team') return name ?? null;
    // A Home administrator manages Teams that are no sharing recipient of theirs: the Team's own page has read it.
    return getTeamSnapshot(scope, { serverId: scope.serverId, teamId: reference.id })?.data?.name ?? null;
}

/** One exact read per mounted principal and credential lifetime, with no directory scan or render-driven refresh. */
export function useApprovalPrincipalName(reference: ApprovalActionReference | undefined, serverId: string | null): Readonly<{
    name: string | null; resolving: boolean;
}> {
    const subject = approvalPrincipal(reference);
    const key = reference?.kind === 'teamMembership' ? JSON.stringify([reference.kind, reference.teamId, reference.id])
        : reference?.kind === 'homeAccount' ? JSON.stringify([reference.kind, reference.id])
        : subject ? sharePrincipalKey(subject) : null;
    const acknowledged = React.useContext(SharePrincipalNamesContext);
    const name = serverId !== null && acknowledged?.serverId === serverId && key !== null
        ? acknowledged.names.get(key) ?? null : null;
    // Keyed by the principal, not the reference object, so an equal reference does not re-read.
    const reading = useScopedSharingRead(name === null ? key : null, serverId,
        (scope, signal, isCurrent) => readApprovalPrincipalName(reference, scope, signal, isCurrent));
    return { name: name ?? reading.value, resolving: name === null && reading.resolving };
}
