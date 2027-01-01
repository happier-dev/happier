import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1, INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskCreateOutputSchema, InternalTaskDeleteOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readActionExecutionFailureRecord, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export async function makeSessionStepTask({ scope, sessionId, step, plan, execute, open, isCurrent }: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    step: Readonly<{ id: string; title: string; summary?: string; vendorRef?: string }>;
    plan: readonly Readonly<{ id: string; title: string }>[];
    execute: (actionId: ActionId, input: unknown) => Promise<unknown>;
    open: (path: string) => void;
    isCurrent: () => boolean;
}>): Promise<void> {
    const key = `session-step-task:${scope.serverId}:${sessionId}:${step.id}`;
    const reportFailure = (failure: unknown, unsure: string, fallback = t('common.requestFailed'), uncertain = false) => {
        if (!isCurrent()) return;
        const record = readActionExecutionFailureRecord(failure) ?? readRecord(failure);
        const code = record.errorCode ?? record.code;
        const outcomeUnknown = uncertain || record.effectAttempted === true || isActionOutcomeUnknownErrorCodeV1(code);
        publishPresentationNotice({
            key,
            severity: 'error',
            message: outcomeUnknown ? unsure : resolveActionExecutionErrorMessage(failure, fallback),
            ...(typeof code === 'string' ? { code } : {}),
        });
    };
    // Some checklists provide only positions. Count same-titled steps in the authored order, before grouping by status.
    let sameTitleBefore = 0;
    if (step.vendorRef === undefined) {
        for (const candidate of plan) {
            if (candidate.id === step.id) break;
            if (candidate.title === step.title) sameTitleBefore += 1;
        }
    }
    const sessionStep = step.vendorRef !== undefined ? { sessionId, stepId: step.id }
        : { sessionId, ...(sameTitleBefore === 0 ? {} : { sameTitleBefore }) };
    try {
        const value = await execute(INTERNAL_TASK_CREATE_ACTION_ID_V1, {
            fields: { title: step.title, ...(step.summary ? { notes: step.summary } : {}) },
            sessionStep,
        });
        if (!isCurrent()) return;
        const result = InternalTaskCreateOutputSchema.parse(value);
        if (result.status !== 'applied' || !('todo' in result)) {
            reportFailure('reason' in result ? { errorCode: result.reason } : result,
                t('taskFromStep.saveUnsure'), t('taskFromStep.failed'), result.status === 'uncertain');
            return;
        }
        const taskId = result.todo.id;
        // A Task somebody has worked with since keeps its content: Undo is only for the untouched one.
        const untouched = result.todo.version === 0;
        let undoStarted = false;
        publishPresentationNotice({
            key,
            message: t(untouched ? 'taskFromStep.made' : 'taskFromStep.already'),
            severity: 'info',
            ...(untouched ? { undo: {
                label: t('common.undo'),
                run: () => {
                    if (!isCurrent() || undoStarted) return;
                    undoStarted = true;
                    void execute(INTERNAL_TASK_DELETE_ACTION_ID_V1, { scope, taskId, expectedVersion: result.todo.version }).then(value => {
                        const deletion = InternalTaskDeleteOutputSchema.parse(value);
                        if (deletion.status === 'deleted') return;
                        const message = deletion.status === 'refused' && deletion.reason === 'task_graph_changed'
                            ? t('plugins.triage.tasks.write.graphChanged') : t('common.requestFailed');
                        reportFailure('reason' in deletion ? { errorCode: deletion.reason } : deletion,
                            t('taskFromStep.undoUnsure'), message, deletion.status === 'uncertain');
                    }).catch(error => reportFailure(error, t('taskFromStep.undoUnsure')));
                },
            } } : {}),
            action: {
                label: t('common.open'),
                run: () => {
                    if (!isCurrent() || undoStarted) return;
                    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, scope.accountId) };
                    open(buildPluginAppPageRoutePath(buildTriageEntryPageV1(entryRef)));
                },
            },
        });
    } catch (error) {
        reportFailure(error, t('taskFromStep.saveUnsure'));
    }
}
