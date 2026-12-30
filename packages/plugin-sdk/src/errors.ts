export {
    isPluginActionHandlerInvocationNotStartedAdvisory,
    isPluginError,
    PluginError,
    readPluginErrorRequestIdV1,
} from '@happier-dev/cli-common/plugins/errors';
export type {
    PluginActionHandlerInvocation,
    PluginErrorData,
} from '@happier-dev/cli-common/plugins/errors';
export {
    isPluginErrorData,
    PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE,
} from '@happier-dev/protocol/plugins/errors';
// Share the host's content-free exception projection with client Action recovery.
export { projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1, ActionFailureCauseV1Schema, ActionFailureCauseV1ProtocolSchema, isActionOutcomeUnknownErrorCodeV1, isActionApprovalDeclinedErrorCode, PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/protocol/actions/actionExecutionResult';
export type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
export { withActionFailureDiagnostic, readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';

export { projectSessionGoalControlDiagnosticDetails } from '@happier-dev/protocol/actions/actionExecutionResult';
export type { SessionGoalControlDiagnosticStage } from '@happier-dev/protocol/actions/actionExecutionResult';
