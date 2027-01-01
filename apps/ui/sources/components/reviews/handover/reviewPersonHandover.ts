import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { buildTaskResourceChangeEntityIdV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { changePersonTaskOffer, readPersonOfferTask, type PersonOfferTask, type PersonTaskActions } from '@/components/sessions/stayInCharge/personTaskOffer';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { postTaskNote } from '@/components/sharing/tasks/showTaskOwnWork';
import { randomUUID } from '@/platform/randomUUID';
import { setReviewHandover } from '@/sync/api/reviews/handover';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { refreshReviewDetail } from '@/sync/engine/reviews/detail';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ReviewDetailData } from '@/sync/store/domains/reviews/detail';
import { t } from '@/text';
import { describeReviewTaskRefusal } from '../finding/reviewFindingsError';

export type ReviewHandoverPerson = Readonly<{ accountId: string; name: string }>;

/** The person who was given the round, with the Review itself or with its Task. */
export type ReviewPersonHolder = Readonly<{
    recipientAccountId: string;
    giverAccountId: string;
    /** It came with the Task, whose discussion holds the message. */
    onTask: boolean;
    /** They took the Task: only they can give it back. */
    taken: boolean;
}>;

/** Why the Home refused, with the next step. */
export function describeReviewHandoverRefusal(error: unknown, name: string | null): string {
    const code = readActionErrorCodeV1(error);
    switch (code) {
        case 'review_handover_recipient_access_required': return t('reviewImprove.giveNeedsAccess', { name: name ?? resolveUnknownAccountActorName('sentence') });
        case 'review_handover_forbidden':
        case 'review_access_forbidden': return t('reviewImprove.giveNeedsEdit');
        case 'review_handover_task_owned': return t('reviewImprove.giveOnTask');
        case 'review_handover_round_mismatch':
        case 'review_round_not_admitted': return t('reviewImprove.giveNewRound');
        case 'review_handover_note_required': return t('reviewImprove.giveNeedsMessage');
        case 'review_handover_content_mode_mismatch':
        case 'review_handover_content_mismatch': return t('reviewImprove.giveNotSaved');
        case 'review_not_found': return t('reviewImprove.giveGone');
        case 'present_user_required': return t('reviewImprove.giveSignedIn');
        case 'review_invalid_request': return t('welcome.serverIncompatibleTitle');
        // An older Home doesn't know the address.
        case null: if (error instanceof Error && 'status' in error && error.status === 404) return t('welcome.serverIncompatibleTitle');
    }
    return resolveActionExecutionErrorMessage(error, t('common.requestFailed'));
}

function describeTaskRefusal(result: Exclude<Awaited<ReturnType<typeof changePersonTaskOffer>>, { kind: 'applied' }>, name: string | null): string {
    return result.kind === 'changed' ? t('session.planOutput.saveConflict')
        : result.kind === 'refused' ? describeReviewTaskRefusal(result.reason) ?? describeReviewHandoverRefusal({ code: result.reason }, name)
        : t('errors.operationFailed');
}

const executeAction = createFrontDoorActionExecute();

/** Who was given this round, and giving it or taking it back. A Review that belongs to a Task goes with its Task. */
export function useReviewPersonHandover({ lifetime, review, round, task }: Readonly<{
    lifetime: ServerAccountScopeLifetime | null | undefined;
    review: ReviewDetailData['review'] | null;
    round: number | null;
    /** The Task it was opened from or belongs to. */
    task?: TaskResourceAddressV1;
}>) {
    const scope = lifetime?.scope ?? null;
    const viewer = scope?.accountId ?? null;
    const reviewId = round === null ? null : review?.reviewId ?? null;
    const { taskId, ownerAccountId } = task ?? {};
    const address = React.useMemo(() => taskId && ownerAccountId ? { taskId, ownerAccountId } : null, [ownerAccountId, taskId]);
    const execute = React.useCallback<PersonTaskActions>((action, input) => executeAction(action, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: scope?.serverId, expectedAccountId: scope?.accountId }), [scope?.accountId, scope?.serverId]);

    const [read, setRead] = React.useState<Readonly<{ address: typeof address; task: PersonOfferTask | null }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!address || !lifetime) return;
        let shown = true;
        let latest = 0;
        const readTask = () => {
            const mine = ++latest;
            void readPersonOfferTask(execute, address).then(task => {
                if (shown && mine === latest && lifetime.isCurrent()) setRead({ address, task });
            });
        };
        const entity = buildTaskResourceChangeEntityIdV1(address);
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)
                && (!event.changeKinds || event.changeKinds.includes('kv')) && event.entityIds?.includes(entity)) readTask();
        });
        readTask();
        return () => { shown = false; unsubscribe(); };
    }, [address, attempt, execute, lifetime]);
    const taskRead = address && read?.address === address ? read : null;

    const fact = review?.handover;
    const holder = React.useMemo((): ReviewPersonHolder | null => {
        if (address) {
            const read = taskRead?.task;
            const ask = read?.ask;
            if (ask?.reviewHandover?.reviewId === reviewId && ask.reviewHandover.roundOrdinal === round
                && (ask.answer === undefined || (ask.answer === 'taken' && read?.owner === ask.to))) {
                return { recipientAccountId: ask.to, giverAccountId: ask.by, onTask: true, taken: ask.answer === 'taken' };
            }
        }
        return fact && fact.roundOrdinal === round
            ? { recipientAccountId: fact.recipientAccountId, giverAccountId: fact.giverAccountId, onTask: false, taken: false } : null;
    }, [address, fact, reviewId, round, taskRead?.task]);
    const people = React.useMemo((): readonly PrincipalRefV1[] | null => {
        const ids = holder ? [...new Set([holder.recipientAccountId, holder.giverAccountId])].filter(id => id !== viewer) : [];
        return ids.length > 0 ? ids.map(accountId => ({ kind: 'account', accountId })) : null;
    }, [holder, viewer]);
    const { names, resolving: naming } = useSharePrincipalNames(people, scope?.serverId ?? null);

    const [busy, setBusy] = React.useState(false);
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const inFlight = React.useRef(false);
    const change = React.useCallback(async (to: Readonly<{ person: ReviewHandoverPerson; message: string }> | null): Promise<string | null> => {
        if (!lifetime?.isCurrent() || reviewId === null || round === null) return t('errors.actionTargetUnavailable');
        // What was given without the Task is taken back without it.
        if (address && (to || holder?.onTask)) {
            const shown = await readPersonOfferTask(execute, address);
            if (!shown) return t('errors.operationFailed');
            const noteId = to?.message ? randomUUID() : undefined;
            const result = await changePersonTaskOffer({ execute, address, shown, lead: shown.savedLeadSessionId, scope: lifetime.scope,
                change: to ? { ask: to.person.accountId, reviewHandover: { reviewId, roundOrdinal: round, ...(noteId ? { noteId } : {}) } } : 'take_back' });
            if (!lifetime.isCurrent()) return null;
            if ('task' in result && result.task) setRead({ address, task: result.task });
            if (result.kind !== 'applied') return describeTaskRefusal(result, to?.person.name ?? null);
            // A message that doesn't go out stays on screen with its words and Retry.
            if (to && noteId) await postTaskNote({ taskRef: { scope: lifetime.scope, ...address }, title: shown.title }, to.message, noteId);
            return null;
        }
        const refused = await setReviewHandover(lifetime.scope, { reviewId, roundOrdinal: round,
            recipient: to ? { accountId: to.person.accountId, message: to.message } : null,
        }).then(() => null, (error: unknown) => describeReviewHandoverRefusal(error, to?.person.name ?? null));
        // A refusal can mean that the page is behind, so it is read again either way.
        await refreshReviewDetail(lifetime.scope, reviewId).catch(() => { /* The detail owner presents its read failure. */ });
        return refused;
    }, [address, execute, holder?.onTask, lifetime, reviewId, round]);
    const give = React.useCallback((person: ReviewHandoverPerson, message: string) => {
        setRefusal(null);
        return change({ person, message });
    }, [change]);
    const takeBack = React.useCallback(async () => {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setRefusal(null);
        try { setRefusal(await change(null)); } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }, [change]);

    const reading = address !== null && taskRead === null;
    const failed = taskRead !== null && taskRead.task === null;
    const mine = holder !== null && holder.recipientAccountId === viewer;
    return {
        holder, mine, viewer, names, naming: naming && names === null, reading, failed, busy, refusal, give, takeBack,
        retry: () => setAttempt(value => value + 1),
        /** Nobody else has it. */
        canGive: !reading && !failed && (holder === null || mine),
    };
}
