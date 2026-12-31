import { isPluginError } from '@happier-dev/plugin-sdk';
import { isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageEntrySessionDeliveryFailureV1 } from '../../actions/entrySessionProtocol.js';
import type { InternalTaskEarlierResultV1 } from '../../internalTasks/detailData.js';
import { mintTriageOpaqueIdV1 } from '../../opaqueId.js';
import { planTriageEntryTaskTakeV1 } from '../../sessions/entrySessionStartController.js';
import { requestTriageNewSessionAuthoringV1 } from '../../sessions/newSessionAuthoring.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1, type TriageNewSessionSeedHostV1 } from '../header/newSessionSeedCommand.js';
import { submitTriageEntrySessionStart, type TriageSessionStartHostV1 } from '../header/startEntrySessionCommand.js';

type TaskEdition = Readonly<{ attempt: InternalTaskEarlierResultV1['by']; version: number }>;
type ChangeRequestHost = TriageSessionStartHostV1
    & TriageNewSessionSeedHostV1 & Pick<PluginUiHostApi, 'selectActionInput'>
    & Readonly<{ readSession(...args: Parameters<PluginUiHostApi['readSession']>): Promise<
        Pick<NonNullable<Awaited<ReturnType<PluginUiHostApi['readSession']>>>, 'lifecycle' | 'serverId'> | null>; }>;

export type TriageTaskChangeRequestEntryV1 = Parameters<typeof requestTriageNewSessionAuthoringV1>[1]['entries'][number]
    & NonNullable<Parameters<typeof requestTriageNewSessionAuthoringV1>[1]['linkEntry']>;

export type TriageTaskChangeRequestResultV1 =
    | Readonly<{ kind: 'sent'; activityFailure?: TriageNewSessionFailureV1 }>
    | Readonly<{ kind: 'changed'; reason: 'task_version_conflict' }>
    | Readonly<{ kind: 'refused'; reason: string; /** The host's own sentence for it. */ message?: string; failure?: TriageNewSessionFailureV1; cause?: TriageEntrySessionDeliveryFailureV1['failureCause']; giveBackFailure?: TriageNewSessionFailureV1 }>
    | Readonly<{ kind: 'uncertain'; failure?: TriageNewSessionFailureV1 }>
    | Readonly<{ kind: 'composerOpened' }>;

export type TriageTaskChangeRequestControlV1 =
    | Readonly<{ offered: false }>
    | Readonly<{
        offered: true;
        /** The returned result this answers; another one is another offer. */
        edition: string;
        send(words: string): Promise<TriageTaskChangeRequestResultV1>;
    }>;

export function readTriageTaskChangeRequestOfferV1(
    canWrite: boolean,
    isCurrentReturn: boolean,
    returned: Pick<InternalTaskEarlierResultV1, 'by'> | undefined,
    shownVersion: number | undefined,
): TaskEdition | null {
    if (!canWrite || !isCurrentReturn || returned === undefined || shownVersion === undefined) return null;
    return { attempt: returned.by, version: shownVersion };
}

const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
const unavailableRecipient = new Set([
    'session_input_archived',
    'session_input_target_unavailable',
    'session_input_unauthorized',
    'session_access_forbidden',
    'session_access_session_not_found',
    'session_not_found',
]);

export function createTriageTaskChangeRequestV1(
    host: ChangeRequestHost,
    { attempt, version, entry, anchorTask }: TaskEdition & Readonly<{ entry: TriageTaskChangeRequestEntryV1; anchorTask: TriageEntryRefV1 }>,
): (words: string) => Promise<TriageTaskChangeRequestResultV1> {
    let press: Promise<TriageTaskChangeRequestResultV1> | undefined;
    async function send(words: string): Promise<TriageTaskChangeRequestResultV1> {
        if (words.trim().length === 0) return { kind: 'refused', reason: 'invalid_input' };
        const take = planTriageEntryTaskTakeV1(fix, { ...entry, take: { expectedVersion: version, replaceAttempt: attempt } });
        if (take == null || !('expectedVersion' in take)) return { kind: 'refused', reason: 'invalid_input' };
        const compose = async (expectedVersion: number): Promise<TriageTaskChangeRequestResultV1> => {
            const result = await requestTriageNewSessionAuthoringV1(host, {
                entries: [entry], linkEntry: entry, take: { ...take, expectedVersion },
                promptText: words, taskComposer: 'instructions', profileId: null, checkoutIntent: 'none', placement: null,
            });
            if (result.status === 'seeded') return { kind: 'composerOpened' };
            if (result.status === 'refused') return { kind: 'refused', reason: result.reason };
            return result.status === 'unavailable'
                ? { kind: 'refused', reason: result.failure?.codes[0] ?? result.status, failure: result.failure }
                : { kind: 'refused', reason: result.status };
        };
        if (attempt.runId !== undefined) return compose(version);

        let session;
        try {
            session = await host.readSession(attempt.sessionId, { includeActivity: false });
        } catch (error) {
            const failure = projectTriageNewSessionFailureV1(error);
            if (failure?.codes.some(code => unavailableRecipient.has(code))) return compose(version);
            return { kind: 'refused', reason: failure?.codes[0] ?? 'unavailable', failure };
        }
        if (session === null || session.lifecycle === 'archived') return compose(version);

        const localId = mintTriageOpaqueIdV1();
        let result;
        try {
            result = await submitTriageEntrySessionStart(host, {
                v: 1, entryRef: entry.entryRef, display: entry.display, sourceInstanceId: entry.sourceInstance.sourceInstanceId,
                workspaceMode: 'reference_only', finalOpen: 'suppressed',
                destination: { kind: 'existing', sessionId: attempt.sessionId,
                    ...(session.serverId === undefined ? {} : { serverId: session.serverId }) },
                take,
                delivery: { kind: 'send', text: words, idempotencyKey: localId, returnResult: true,
                    attachments: [{ entryRef: entry.entryRef, display: entry.display,
                        sourceInstanceId: entry.sourceInstance.sourceInstanceId, title: entry.presentation.label }] },
            });
        } catch (error) {
            const failure = projectTriageNewSessionFailureV1(error);
            if (!isPluginError(error) || (error.data.effectAttempted !== false && !isPluginActionHandlerInvocationNotStartedAdvisory(error))) {
                return { kind: 'uncertain', failure };
            }
            if (failure?.codes.some(code => unavailableRecipient.has(code))) return compose(version);
            return { kind: 'refused', reason: error.code, message: error.message, failure, cause: error.data.failureCause };
        }
        if ('type' in result && result.type === 'linkPending') {
            if (result.takeRefusal === 'task_version_conflict') return { kind: 'changed', reason: result.takeRefusal };
            return { kind: 'refused', reason: result.takeRefusal ?? result.failure?.codes[0] ?? 'linkPending', failure: result.failure };
        }
        if (!('type' in result)) return { kind: 'refused', reason: 'approval_required' };
        if (result.type !== 'opened' && result.type !== 'linked' && result.type !== 'openPending') {
            return { kind: 'refused', reason: result.type };
        }
        if (result.delivery === 'accepted' || result.delivery === 'alreadyAccepted') {
            try {
                await host.executeAction('discussion.post', { anchorTask, localId, content: {
                    v: 1, parts: [{ t: 'text', text: words.normalize('NFC') }], taskChangeRequest: true,
                } });
                return { kind: 'sent' };
            } catch (error) {
                return { kind: 'sent', activityFailure: projectTriageNewSessionFailureV1(error) ?? { codes: ['action_failed'] } };
            }
        }
        const { deliveryFailure, deliveryResult } = result;
        const failure = deliveryFailure?.diagnostic;
        if (result.delivery !== 'rejected') return { kind: 'uncertain', failure };
        const code = deliveryResult && 'code' in deliveryResult && typeof deliveryResult.code === 'string' ? deliveryResult.code : undefined;
        if (result.type === 'openPending' && result.takeExpectedVersion !== undefined
            && (unavailableRecipient.has(code ?? '') || failure?.codes.some(item => unavailableRecipient.has(item)))) {
            return compose(result.takeExpectedVersion);
        }
        const giveBackFailure = result.type === 'openPending' ? result.failure : undefined;
        return { kind: 'refused', reason: code ?? failure?.codes[0] ?? result.delivery, failure,
            cause: deliveryFailure?.failureCause, giveBackFailure };
    }
    return words => {
        press ??= send(words).then(result => {
            // A refused or closed attempt may go again; an accepted or unclear one never goes twice.
            if (result.kind === 'refused' || result.kind === 'composerOpened') press = undefined;
            return result;
        });
        return press;
    };
}
