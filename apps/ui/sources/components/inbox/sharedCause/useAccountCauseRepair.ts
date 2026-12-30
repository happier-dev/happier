import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import { presentSessionAuthSwitchFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { continueOnSameAccount } from '@/components/sessions/usageLimitRecovery/continueOnSameAccount';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useProjectedQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { connectedAccountNeedsSignIn } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

/** What a Session's part of the repair came to, for the turn that had failed then; no refusal means it was given the account. */
type Asked = Readonly<{ turnId: string; refusal: string | null }>;

/** One line under a Session's title: its computer didn't answer, or the account switch's own words. */
function presentRefusal(code: string | undefined): string {
    return code === 'unavailable' ? t('errors.machineNotAnswering') : presentSessionAuthSwitchFailure(code).replace(/\n+/g, ' ');
}

/** Sign the account in once, then give it back to each Session it stopped, so that each goes on by itself. */
export function useAccountCauseRepair(cause: InboxAccountCause) {
    const { serverId, serviceId, profileId } = cause;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const account = React.useMemo(() => {
        const service = parseQualifiedPluginContributionKey(serviceId);
        return service ? { service, accountId: profileId } : null;
    }, [profileId, serviceId]);
    const targets = React.useMemo(() => account ? [{ key: 'account', target: { kind: 'account' as const, account } }] : [], [account]);
    const { presentationsByKey, serviceTitleByKey, accounts } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    const frontDoor = React.useMemo(createFrontDoorActionExecute, []);
    const [asked, setAsked] = React.useState<ReadonlyMap<string, Asked>>(() => new Map());
    const [busy, setBusy] = React.useState(false);
    const known = account && accounts.find(({ ref }) => ref.accountId === profileId
        && ref.service.pluginId === account.service.pluginId && ref.service.localId === account.service.localId);
    const signedIn = !!known && !connectedAccountNeedsSignIn(known.status);
    const left = cause.affected.filter(session => {
        const answer = asked.get(session.itemKey);
        return session.held && !(answer?.turnId === session.turnId && answer.refusal === null);
    });

    const repair = async () => {
        if (busy || !account || !binding?.isCurrent()) return;
        setBusy(true);
        try {
            if (!signedIn && (await presentConnectSheet({ intent: 'reconnect', account, scope: binding.scope })).kind === 'dismissed') return;
            await Promise.all(left.map(async session => {
                const outcome = await continueOnSameAccount({ scope: binding.scope, serviceId, profileId, groupId: session.groupId,
                    sessionId: session.address.id, executeConfirmed: frontDoor.confirmed });
                if (!binding.isCurrent()) return;
                setAsked(previous => new Map(previous).set(session.itemKey, { turnId: session.turnId,
                    refusal: outcome.status === 'done' ? null : presentRefusal(outcome.code) }));
            }));
        } finally {
            setBusy(false);
        }
    };

    return {
        account, signedIn, asked, busy,
        name: serviceTitleByKey.account || serviceId,
        presentation: presentationsByKey.account,
        /** Absent when nobody is left to continue, or when this account isn't one the person can sign in to. */
        repair: binding && known && left.length > 0 ? () => { void repair(); } : undefined,
    };
}
