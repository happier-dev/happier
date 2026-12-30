import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskDeleteOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import {
    buildTriageEntryPageV1,
    INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
    INTERNAL_TASK_SOURCE_V1,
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
    const reportFailure = (key: string, failure: unknown, fallback = t('common.requestFailed')) => {
        if (!isCurrent()) return;
        const record = readActionExecutionFailureRecord(failure);
        const code = record?.errorCode ?? record?.code;
        publishPresentationNotice({
            key,
            severity: 'error',
            message: resolveActionExecutionErrorMessage(failure, fallback),
            ...(typeof code === 'string' ? { code } : {}),
        });
    };
    const source = INTERNAL_TASK_SOURCE_V1;
    const failureKey = `session-step-task:${scope.serverId}:${sessionId}`;
    try {
        const result = await execute('action.invoke', {
            action: { pluginId: source.pluginId, localId: TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1 },
            input: {
                v: 1,
                source, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
                kindId: 'task', fields: { title: step.title, ...(step.summary ? { body: step.summary } : {}) },
                linkSession: { selector: 'sessions', addresses: [{ serverId: scope.serverId, sessionId }] },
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
                creation.kind === 'uncertain' ? undefined : t('taskFromStep.failed'));
            return;
        }
        const entryRef = { source, ...creation.observation.localRef };
        const key = `${failureKey}:${entryRef.entryId}`;
        const created = t('taskFromStep.made');
        publishPresentationNotice({
            key,
            message: linkedResult && 'sessionLink' in linkedResult && linkedResult.sessionLink === 'linked'
                ? created : `${created}. ${t('plugins.triage.sessionLinks.linkFailed')}`,
            severity: 'info',
            undo: {
                label: t('common.undo'),
                run: () => {
                    if (!isCurrent()) return;
                    void execute(INTERNAL_TASK_DELETE_ACTION_ID_V1, { scope, taskId: entryRef.entryId }).then(value => {
                        const deletion = InternalTaskDeleteOutputSchema.parse(value);
                        if (deletion.status !== 'deleted') reportFailure(key, 'reason' in deletion ? { errorCode: deletion.reason } : deletion);
                    }).catch(error => reportFailure(key, error));
                },
            },
            action: {
                label: t('common.open'),
                run: () => {
                    if (isCurrent()) open(buildPluginAppPageRoutePath(buildTriageEntryPageV1(entryRef)));
                },
            },
        });
    } catch (error) {
        reportFailure(failureKey, error);
    }
}
