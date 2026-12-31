import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskDeleteOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
    buildTriageEntryPageV1,
    INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
    INTERNAL_TASK_SOURCE_V1,
    TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
    TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1,
    TriageTaskWriteResultV1Schema,
} from '@happier-dev/triage-protocol/v1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readActionExecutionFailureRecord, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export async function makeSessionStepTask({ scope, sessionId, step, execute, open, isCurrent }: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    step: Readonly<{ title: string; summary?: string }>;
    execute: (actionId: ActionId, input: unknown) => Promise<unknown>;
    open: (path: string) => void;
    isCurrent: () => boolean;
}>): Promise<void> {
    const readFailure = (failure: unknown) => {
        const record = readActionExecutionFailureRecord(failure) ?? readRecord(failure);
        const code = record.errorCode ?? record.code;
        return { code, uncertain: record.effectAttempted === true || isActionOutcomeUnknownErrorCodeV1(code) };
    };
    const reportFailure = (key: string, failure: unknown, unsure: string, fallback = t('common.requestFailed'), uncertain = false) => {
        if (!isCurrent()) return;
        const settlement = readFailure(failure);
        const code = settlement.code;
        publishPresentationNotice({
            key,
            severity: 'error',
            message: uncertain || settlement.uncertain ? unsure : resolveActionExecutionErrorMessage(failure, fallback),
            ...(typeof code === 'string' ? { code } : {}),
        });
    };
    const source = INTERNAL_TASK_SOURCE_V1;
    const sourceInstanceId = INTERNAL_TASK_SOURCE_INSTANCE_ID_V1;
    const session = { selector: 'sessions', addresses: [{ serverId: scope.serverId, sessionId }] } as const;
    const failureKey = `session-step-task:${scope.serverId}:${sessionId}`;
    try {
        const result = await execute('action.invoke', {
            action: { pluginId: source.pluginId, localId: TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1 },
            input: {
                v: 1,
                source, sourceInstanceId,
                kindId: 'task', fields: { title: step.title, ...(step.summary ? { body: step.summary } : {}) },
                linkSession: session,
            },
        });
        if (!isCurrent()) return;
        const linkedResult = typeof result === 'object' && result !== null && 'kind' in result &&
            result.kind === 'createdAndLinkAttempted' && 'creation' in result ? result : null;
        const creation = TriageTaskWriteResultV1Schema.parse(linkedResult ? linkedResult.creation : result);
        if (creation.kind !== 'applied') {
            reportFailure(failureKey, creation.kind === 'refused'
                ? { errorCode: creation.reason, error: creation.message }
                : { errorCode: creation.failure?.code ?? 'outcome_unknown' },
                t('taskFromStep.saveUnsure'), t('taskFromStep.failed'), creation.kind === 'uncertain');
            return;
        }
        const entryRef = { source, ...creation.observation.localRef };
        const key = `${failureKey}:${entryRef.entryId}`;
        const created = t('taskFromStep.made');
        const observation = creation.observation;
        let linking = false;
        let undoStarted = false;
        let linked = false;

        const undo = {
            label: t('common.undo'),
            run: () => {
                if (!isCurrent() || undoStarted) return;
                undoStarted = true;
                void execute(INTERNAL_TASK_DELETE_ACTION_ID_V1, { scope, taskId: entryRef.entryId }).then(value => {
                    const deletion = InternalTaskDeleteOutputSchema.parse(value);
                    if (deletion.status !== 'deleted') reportFailure(key, 'reason' in deletion ? { errorCode: deletion.reason } : deletion, t('taskFromStep.undoUnsure'));
                }).catch(error => reportFailure(key, error, t('taskFromStep.undoUnsure')));
            },
        };

        function publishLinkSettlement(status: unknown) {
            if (!isCurrent() || undoStarted) return;
            linked = status === 'linked';
            publishPresentationNotice({
                key,
                message: linked ? created : t(status === 'unknown' ? 'taskFromStep.linkUnsure' : 'taskFromStep.notLinked'),
                severity: 'info',
                undo,
                action: linked ? {
                    label: t('common.open'),
                    run: () => {
                        if (isCurrent()) open(buildPluginAppPageRoutePath(buildTriageEntryPageV1(entryRef)));
                    },
                } : { label: t('taskFromStep.link'), run: () => { void link(); } },
            });
        }

        async function link() {
            if (!isCurrent() || linking || linked || undoStarted) return;
            linking = true;
            let status: unknown;
            try {
                const result = await execute('action.invoke', {
                    action: { pluginId: source.pluginId, localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 },
                    input: {
                        v: 1, entryRef, sourceInstanceId, sessionId: session,
                        display: { locator: observation.locator, scopeLabel: observation.snapshot.scopeLabel },
                    },
                });
                status = readRecord(result).status;
            } catch (error) {
                status = readFailure(error).uncertain ? 'unknown' : 'failed';
            } finally {
                linking = false;
            }
            publishLinkSettlement(status);
        }

        publishLinkSettlement(readRecord(linkedResult).sessionLink);
    } catch (error) {
        reportFailure(failureKey, error, t('taskFromStep.saveUnsure'));
    }
}
