import { DatabaseOperationResultV1Schema, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { SessionInputHandoffResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import {
    isPluginActionConfirmationDeclined,
    projectPluginActionControlExecutionV1,
    projectPluginActionRejectionV1,
    type PluginActionExecution,
    type PluginTranslate,
} from '@happier-dev/plugin-ui/actionSettlement';

const text: PluginTranslate = (key, fallback) => fallback ?? key;
/** The host owns transport uncertainty and approval; this only opens its business result. */
export function databaseActionSettlement(execution: PluginUiActionControlExecution,
    operation: Extract<DatabaseOperationResultV1, { ok: true }>['operation']): PluginActionExecution<DatabaseOperationResultV1> {
    const settled = projectPluginActionControlExecutionV1(execution, text);
    if (settled.status !== 'success') return settled;
    if (isPluginActionApprovalRequestCreated(settled.result)) return { status: 'pending' };
    const result = DatabaseOperationResultV1Schema.safeParse(settled.result);
    return result.success && (!result.data.ok || result.data.operation === operation) ? { ...settled, result: result.data }
        : projectPluginActionRejectionV1(new TypeError('Database Action returned an invalid result.'), text);
}

/** Preserve the Session author's own settlement through Database Compose controls. */
export function databaseBriefComposeError(execution: PluginUiActionControlExecution, translate: PluginTranslate):
    PluginActionExecution | Readonly<{ title: string; details?: string }> | null | undefined {
    const settled = projectPluginActionControlExecutionV1(execution, translate);
    if (isPluginActionConfirmationDeclined(settled) || settled.status === 'pending') return undefined;
    if ('code' in settled) return settled;
    if (settled.status === 'success' && isPluginActionApprovalRequestCreated(settled.result)) return undefined;
    const parsed = settled.status === 'success' ? SessionInputHandoffResultV1Schema.safeParse(settled.result) : null;
    const handoff = parsed?.success ? parsed.data : null;
    if (handoff?.kind === 'composed' || handoff?.kind === 'cancelled') return null;
    if (handoff?.kind === 'failed') return projectPluginActionControlExecutionV1(handoff.failure, translate);
    const authoring = handoff?.kind === 'authoringResult' ? handoff.result : undefined;
    if (authoring?.kind === 'opened') return null;
    const failure = handoff?.kind === 'unavailable' ? handoff : authoring;
    const details = failure && 'reason' in failure ? failure.reason : undefined;
    return { title: translate('plugins.database.insights.composerUnavailable', 'The brief could not be opened in the Composer.'),
        ...(details === undefined ? {} : { details }) };
}
