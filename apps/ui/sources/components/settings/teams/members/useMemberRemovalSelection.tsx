import * as React from 'react';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';
import { ListMultiSelectionProvider, ListSelectionActionBar, useListMultiSelectionController } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { removeTeamMember } from '@/sync/ops/teams/teamMemberOperations';
import { isTeamActionApprovalPendingError, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';

import { readTeamSeatRemovalNotice } from '../plan/teamSeatRemovalNotice';
import { teamMemberRefusalLabel } from './teamMemberPresentation';
import { readTeamMemberRejoinNotice } from './teamMemberRejoin';

type RemovalResult = Readonly<{ name: string; failure: HomeDomainFailure | null }>;

/** Both roster presentations share selection, count confirmation and the existing single-member Action. */
export function useMemberRemovalSelection(input: Readonly<{
    scope: ServerAccountScope | null;
    address: TeamAddress;
    teamName: string;
    canMutate: boolean;
    rows: readonly TeamMembershipV1[];
    reload: () => void | Promise<void>;
}>) {
    const store = useListMultiSelectionController({ rows: 'collection',
        scopeKey: `${input.scope?.serverId}:${input.scope?.accountId}:${input.address.teamId}` });
    useListSelectionBarPresence(store);
    const [busy, setBusy] = React.useState(false);
    const inFlight = React.useRef(false);
    const [results, setResults] = React.useState<ReadonlyMap<string, RemovalResult>>(new Map());
    const approvals = useActionApprovalContinuation({
        scopeKey: `${input.scope?.serverId}:${input.scope?.accountId}:${input.address.teamId}:member-removal`,
        serverId: input.address.serverId,
        onExecuted: () => { void input.reload(); },
    });
    const membersById = React.useMemo(() => new Map(input.rows.map(member => [member.id, member])), [input.rows]);
    const remove = async (_actionId: string, keys: readonly string[]) => {
        if (inFlight.current || !input.scope || !input.canMutate || approvals.approvalPending) return;
        const scope = input.scope;
        const members = keys.flatMap(key => { const member = membersById.get(key); return member ? [member] : []; });
        if (members.length === 0) return;
        const viewerIndex = members.findIndex(member => member.accountId === scope.accountId);
        inFlight.current = true;
        setBusy(true);
        try {
            const removed = { teamId: input.address.teamId, membershipIds: members.map(member => member.id) };
            const confirmed = await Modal.confirm(
                t('teams.members.removal.bulkTitle', { count: members.length, team: input.teamName }),
                [t('teams.members.removal.bulkBody', { count: members.length }),
                    viewerIndex >= 0 ? t('teams.leave.description') : null, await readTeamSeatRemovalNotice(scope, removed),
                    readTeamMemberRejoinNotice(scope, removed)].filter(Boolean).join('\n\n'),
                { confirmText: t('common.remove'), destructive: true },
            );
            if (!confirmed) return;
            if (viewerIndex >= 0 && viewerIndex < members.length - 1) {
                members.push(...members.splice(viewerIndex, 1));
            }
            setResults(new Map());
            for (const member of members) {
                const name = resolveAccountDisplayName({ profile: member.account, accountId: member.accountId,
                    viewerAccountId: scope.accountId }).name;
                const record = (failure: HomeDomainFailure | null) => {
                    setResults(current => new Map(current).set(member.id, { name, failure }));
                    if (!failure) store.setSelectedKeys([...store.getSnapshot().selectedKeys].filter(key => key !== member.id));
                };
                try {
                    const outcome = await removeTeamMember({ scope, address: input.address, membershipId: member.id,
                        approval: 'surface_confirmed',
                        onApprovalFailed: (code, refusal) => record(homeDomainFailureFromActionFailure(
                            refusal ?? { errorCode: code }, 'teams.members.remove')),
                    });
                    record(outcome.kind === 'failed' ? outcome.failure : null);
                } catch (cause) {
                    if (!isTeamActionApprovalPendingError(cause)) throw cause;
                    approvals.requestApproval(cause.registration);
                    // Continue only after this existing approval settles; the remaining selection is retained.
                    break;
                }
            }
            void input.reload();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    };
    const selection = React.useMemo(() => ({ multiple: { store,
        isItemSelectable: (member: TeamMembershipV1) => member.capabilities.remove,
    } }), [store]);
    const bar = <CorePluginUiPresentationScope><ListMultiSelectionProvider store={store}>
        <ListSelectionActionBar testID="team-members-selection-bar"
            actions={[{ id: 'remove', label: t('common.remove'), glyph: 'delete', tone: 'danger', busy,
                disabled: busy || !input.canMutate || approvals.approvalPending, testID: 'team-members-bulk-remove' }]}
            onAction={remove} />
    </ListMultiSelectionProvider></CorePluginUiPresentationScope>;
    const outcomeRows = <>
        {approvals.approvalPending ? <AttentionBanner testID="team-members-bulk-approval"
            title={t('approvals.title')} tone="neutral"
            action={{ label: t('approvals.review'), onPress: approvals.openApproval }} /> : null}
        {[...results].map(([id, result]) => result.failure ? (
            <AttentionBanner key={id} testID={`team-members-bulk-result:${id}`} title={result.name}
                description={teamMemberRefusalLabel(result.failure) ?? undefined} />
        ) : <Item key={id} testID={`team-members-bulk-result:${id}`} title={result.name}
            subtitle={t('teams.members.removal.removed')} mode="info" showChevron={false} />)}
    </>;
    return { store, selection, bar, outcomeRows };
}
