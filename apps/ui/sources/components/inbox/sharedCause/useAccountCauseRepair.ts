import * as React from 'react';
import { create } from 'zustand';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { InboxAccountCause, InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { presentSessionAuthSwitchFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { continueOnSameAccount } from '@/components/sessions/usageLimitRecovery/continueOnSameAccount';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { useInboxAccountCauseProfile } from '@/hooks/inbox/useInboxAccountCauses';
import { useProjectedQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';
import { connectedAccountNeedsSignIn } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import { readServerAccountScopeKeyPrefix } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

/** What a Session's part of the repair came to, for the turn that had failed then; no refusal means it was given the account. */
type Asked = Readonly<{ turnId: string; refusal: string | null }>;
/** A Session a cause holds up, with why its own part of the repair was refused. */
export type RepairedSession = InboxSharedCause['affected'][number] & Readonly<{ refusal?: string }>;

/** The row and its open detail are two views of one repair: pressed in one, it shows in both. */
const useRepairs = create<Readonly<{ busy: ReadonlySet<string>; asked: ReadonlyMap<string, Asked> }>>(() => ({ busy: new Set(), asked: new Map() }));

function setBusy(key: string, busy: boolean): void {
    useRepairs.setState(state => {
        const next = new Set(state.busy);
        if (busy) next.add(key); else next.delete(key);
        return { busy: next };
    });
}

/** One line under a Session's title: its computer didn't answer, or the account switch's own words. */
function presentRefusal(code: string | undefined): string {
    return code === 'unavailable' ? t('errors.machineNotAnswering') : presentSessionAuthSwitchFailure(code).replace(/\n+/g, ' ');
}

/** Sign the account in once, then give it back to each Session it stopped, so that each goes on by itself. */
export function useAccountCauseRepair(cause: InboxAccountCause) {
    const { serverId, serviceId, profileId } = cause;
    const { binding: currentBinding } = useServerCredentialAccountScopeBinding(serverId);
    const owner = readServerAccountScopeKeyPrefix(cause.key)?.scope;
    const binding = currentBinding && owner?.accountId === currentBinding.accountId
        && areServerProfileIdentifiersEquivalent(owner.serverId, currentBinding.serverId) ? currentBinding : null;
    const profileSource = useInboxAccountCauseProfile(binding?.scope ?? null);
    const account = React.useMemo(() => {
        const service = parseQualifiedPluginContributionKey(serviceId);
        return service ? { service, accountId: profileId } : null;
    }, [profileId, serviceId]);
    const targets = React.useMemo(() => account ? [{ key: 'account', target: { kind: 'account' as const, account } }] : [], [account]);
    const { presentationsByKey, serviceTitleByKey, accounts } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets, profileSource);
    const frontDoor = React.useMemo(createFrontDoorActionExecute, []);
    const asked = useRepairs(state => state.asked);
    const busy = useRepairs(state => state.busy.has(cause.key));
    const answerOf = (session: InboxAccountCause['affected'][number]) => {
        const answer = asked.get(`${cause.key}:${session.itemKey}`);
        return session.held && answer?.turnId === session.turnId ? answer : undefined;
    };
    const known = account && accounts.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account));
    const signedIn = !!known && !connectedAccountNeedsSignIn(known.status);
    const left = cause.affected.filter(session => session.held && answerOf(session)?.refusal !== null);

    const repair = async () => {
        if (busy || !account || !binding?.isCurrent()) return;
        setBusy(cause.key, true);
        try {
            if (!signedIn) {
                const result = await presentConnectSheet({ intent: 'reconnect', account, scope: binding.scope });
                // Another account connected in its place is not the one these Sessions run on.
                if (result.kind === 'dismissed' || !sameQualifiedConnectedAccountRef(result.account, account)) return;
            }
            await Promise.all(left.map(async session => {
                const outcome = await continueOnSameAccount({ scope: binding.scope, serviceId, profileId, groupId: session.groupId,
                    sessionId: session.address.id, executeConfirmed: frontDoor.confirmed });
                if (!binding.isCurrent()) return;
                const answer: Asked = { turnId: session.turnId, refusal: outcome.status === 'done' ? null : presentRefusal(outcome.code) };
                useRepairs.setState(state => ({ asked: new Map(state.asked).set(`${cause.key}:${session.itemKey}`, answer) }));
            }));
        } finally {
            setBusy(cause.key, false);
        }
    };

    return {
        account, signedIn, signedOut: known && !signedIn ? known : undefined, busy,
        sessions: cause.affected.map((session): RepairedSession => {
            const answer = answerOf(session);
            if (!answer) return session;
            if (answer.refusal !== null) return { ...session, refusal: answer.refusal };
            // The account was given back to it: until its next turn shows, nothing more is known.
            return session.standing === 'waiting' ? { ...session, standing: 'unknown' } : session;
        }),
        name: serviceTitleByKey.account || serviceId,
        presentation: presentationsByKey.account,
        /** Available while the account needs sign-in or one of its Sessions needs to continue. */
        repair: binding && known && (!signedIn || left.length > 0) ? () => { void repair(); } : undefined,
    };
}
