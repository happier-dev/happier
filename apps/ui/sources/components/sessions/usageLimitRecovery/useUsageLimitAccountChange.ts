import * as React from 'react';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';

import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { presentSessionAuthSwitchFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { useQualifiedConnectedAccountQuotaSnapshots } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountQuota';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectConnectedServiceQuotaSummaryMeters } from '@/sync/domains/connectedServices/connectedServiceQuotaBadges';
import { presentConnectedServiceQuotaFreshness } from '@/sync/domains/connectedServices/presentConnectedServiceQuotaFreshness';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

import { changeUsageLimitAccounts, readUsageLimitAccountWindow, type UsageLimitAccountChoice, type UsageLimitAccountChange, type UsageLimitAccountWorker } from './usageLimitAccountWindow';
import { readUsageLimitCrew } from './usageLimitCrew';
import type { UsageLimitLinkedInput } from './usageLimitLinkedTurn';
import type { UsageLimitOtherAccount } from './UsageLimitWays';

const EMPTY_ACCOUNTS: readonly UsageLimitAccountChoice[] = [];

export type UsageLimitAccountChangeRow = WorkWentOnRow & Readonly<{ linkedInput?: UsageLimitLinkedInput }>;

export type UsageLimitAccountChangeState = Readonly<{
    accounts: readonly UsageLimitOtherAccount[] | null;
    change: (accountKey: string, memberKeys?: readonly string[]) => Promise<void>;
    rows: readonly UsageLimitAccountChangeRow[] | null;
    account: string | null;
    close: () => void;
}>;

type Moment = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    sessionId: string;
    choice: UsageLimitAccountChoice;
    rows: readonly UsageLimitAccountChangeRow[];
}>;

function readWorkers(projection: WorkProjection, lead: Readonly<{ address: ActionSessionAddressV1; agentId: string | null }>) {
    const { held } = readUsageLimitCrew(projection, lead.agentId);
    const workers: UsageLimitAccountWorker[] = [{
        key: 'lead', title: lead.agentId ? formatAgentLikeIdForDisplay(lead.agentId) : t('newSession.wizardSection.agent'),
        agentId: lead.agentId, address: lead.address,
    }];
    for (const helper of held) {
        // A held Run without a Session address cannot be included in this Session Action.
        if (helper.open.kind !== 'session') return [];
        if (helper.open.sessionId === lead.address.sessionId) continue;
        workers.push({ key: helper.key, title: helper.title, agentId: helper.agentId,
            address: { serverId: lead.address.serverId, sessionId: helper.open.sessionId } });
    }
    return workers;
}

function pendingRow({ key, title, agentId }: UsageLimitAccountWorker): WorkWentOnRow {
    return { key, title, agentId, line: t('stayInCharge.notYet'), changed: 'pending', wentOn: 'pending' };
}

function readAccountChangeRow(
    { changed, outcome, continuationV1 }: UsageLimitAccountChange,
    binding: ServerCredentialAccountScopeBinding,
): UsageLimitAccountChangeRow {
    const row = pendingRow(outcome.target);
    const refused = outcome.status === 'refused';
    const line = outcome.status === 'done' ? row.line
        : outcome.status === 'pending' && !outcome.code ? row.line : presentSessionAuthSwitchFailure(outcome.code);
    return {
        ...row,
        line,
        changed: changed === true || outcome.status === 'done' ? 'done' : refused ? 'refused' : 'pending',
        ...(continuationV1?.status === 'admitted' ? { linkedInput: {
            binding, sessionId: outcome.target.address.sessionId, localId: continuationV1.localId,
        } } : {}),
    };
}

/** Mount with the account window. A null Work projection suspends choice reads while retaining an open result. */
export function useUsageLimitAccountChange({ projection, lead }: Readonly<{
    projection: WorkProjection | null;
    lead: Readonly<{ address: ActionSessionAddressV1; agentId: string | null }>;
}>): UsageLimitAccountChangeState {
    const { serverId, sessionId } = lead.address;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const activeServerId = useActiveServerSnapshot().serverId;
    const frontDoor = React.useMemo(createFrontDoorActionExecute, []);
    const [window, setWindow] = React.useState<Readonly<{
        binding: ServerCredentialAccountScopeBinding; workerKey: string; accounts: readonly UsageLimitAccountChoice[];
    }> | null>(null);
    const [moment, setMoment] = React.useState<Moment | null>(null);
    const inFlight = React.useRef<ServerCredentialAccountScopeBinding | null>(null);
    const workers = projection ? readWorkers(projection, lead) : [];
    const workerKey = JSON.stringify(workers);
    React.useEffect(() => {
        if (!binding?.isCurrent() || workers.length === 0) return;
        const abort = new AbortController();
        const retirement = binding.onRetire(() => abort.abort());
        void readUsageLimitAccountWindow({ scope: binding.scope, workers, signal: abort.signal }).then(({ accounts }) => {
            if (!abort.signal.aborted && binding.isCurrent()) setWindow({ binding, workerKey, accounts });
        }, () => {
            if (!abort.signal.aborted && binding.isCurrent()) setWindow({ binding, workerKey, accounts: EMPTY_ACCOUNTS });
        });
        return () => { abort.abort(); retirement.dispose(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- workerKey names every requested address and row identity.
    }, [binding, workerKey]);

    const loaded = projection && workers.length === 0 ? EMPTY_ACCOUNTS
        : window && window.binding === binding && window.workerKey === workerKey ? window.accounts : null;
    const choices = loaded ?? EMPTY_ACCOUNTS;
    const currentMoment = moment && moment.binding === binding && moment.sessionId === sessionId ? moment : null;
    const quotaHomeIsActive = choices.length > 0 && areServerProfileIdentifiersEquivalent(activeServerId, serverId);
    const quotaRefs = quotaHomeIsActive ? choices.flatMap(choice => choice.accountRef ?? []) : [];
    const snapshots = useQualifiedConnectedAccountQuotaSnapshots(quotaRefs);
    const now = Date.now();
    let quotaIndex = 0;
    const accounts = choices.map(({ key, label, accountRef }) => {
        const snapshot = accountRef && quotaHomeIsActive ? snapshots[quotaIndex++] : null;
        const meters = snapshot?.meters ?? [];
        const primary = selectConnectedServiceQuotaSummaryMeters({ meters, meterIds: meters.map(meter => meter.meterId), strategy: 'min_remaining' })[0];
        const percent = primary?.meter?.status === 'ok' ? primary.remainingPct : null;
        return {
            key,
            label,
            leftRatio: percent === null ? null : percent / 100,
            staleSince: percent === null ? null : presentConnectedServiceQuotaFreshness(snapshot, now).staleSince,
        };
    });

    const change = async (accountKey: string, memberKeys?: readonly string[]) => {
        if (!binding?.isCurrent() || inFlight.current === binding) return;
        const retry = !!memberKeys && currentMoment &&
            (accountKey === currentMoment.choice.key || accountKey === currentMoment.choice.label) ? currentMoment : null;
        const choice = retry ? retry.choice : choices.find(account => account.key === accountKey);
        if (!choice || (memberKeys && !retry)) return;
        const retryKeys = retry && new Set(retry.rows.filter(row => row.changed === 'refused' && memberKeys?.includes(row.key)).map(row => row.key));
        const eligible = retryKeys ? choice.targets.filter(target => retryKeys.has(target.key)) : choice.targets;
        if (!eligible.length) return;
        inFlight.current = binding;
        try {
            // Retry asks the current daemon owner for the same credential, using each refused helper's current routing.
            const refreshed = retry && await readUsageLimitAccountWindow({ scope: binding.scope, workers: eligible });
            if (!binding.isCurrent()) return;
            const currentChoice = refreshed ? refreshed.accounts.find(account => account.key === choice.key) : choice;
            if (!currentChoice) return;
            const starting = new Map(eligible.map(worker => [worker.key, pendingRow(worker)]));
            const rows = retry ? retry.rows.map(row => starting.get(row.key) ?? row) : [...starting.values()];
            setMoment({ binding, sessionId, choice, rows });
            // Each on its own: a chat starts again with the new account, so one after the other the last one stands still for minutes.
            await Promise.all(currentChoice.targets.map(async target => {
                const results = await changeUsageLimitAccounts({ account: { ...currentChoice, targets: [target] }, executeConfirmed: frontDoor.confirmed,
                    context: { surface: 'ui', serverId } });
                if (!binding.isCurrent()) return;
                const settled = new Map(results.map(result => [result.outcome.target.key, readAccountChangeRow(result, binding)]));
                setMoment(previous => previous?.binding === binding && previous.sessionId === sessionId && previous.choice === choice
                    ? { ...previous, rows: previous.rows.map(row => settled.get(row.key) ?? row) } : previous);
            }));
        } finally {
            if (inFlight.current === binding) inFlight.current = null;
        }
    };

    // Null while the choices are read: the window waits instead of saying that no account fits.
    return { accounts: loaded && accounts, change, rows: currentMoment?.rows ?? null, account: currentMoment?.choice.label ?? null, close: () => setMoment(null) };
}
