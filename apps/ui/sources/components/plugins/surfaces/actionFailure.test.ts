import { expect, it } from 'vitest';
import { PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE } from '@happier-dev/protocol/plugins/actions/v2';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import { createPluginSurfaceActionFailureError, projectClientActionInvocationFailure, clientActionPreparationFailure } from './actionFailure';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { triageTaskWriteInvocationFailureV1 } from '../../../../../../packages/plugins/triage/src/actions/taskWriteFailure';

it.each([
    { code: 'plugin_action_aborted', reason: 'plugin_action_aborted' },
    { code: 'plugin_action_outcome_unknown', reason: 'plugin_ui_action_read_failed' },
])('preserves the invocation owner terminal result $code', ({ code, reason }) => {
    const outcome = projectClientActionInvocationFailure({ status: 'unavailable', code, message: code }, { readOnly: true }, {});
    expect(outcome).toMatchObject({ ok: false, reason });
    const payload = readPluginSurfaceHostApiErrorPayload(createPluginSurfaceActionFailurePayload(outcome));
    expect(payload).not.toBeNull();
    expect(payload?.message).not.toBe(code);
});

it('shows how to repair a personal share refusal from the Action input owner', () => {
    const message = 'Use your own connected account or an account shared by a Team.';
    const result = projectClientActionInvocationFailure({
        status: 'invalid', code: 'plugin_action_input_schema_invalid', message,
        issues: [{ code: PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE, path: ['account'], message }],
    }, { readOnly: false }, {});
    expect(presentActionExecutionFailure({ ...result, errorCode: result.reason }).reason).toContain(message);
});

it('lets a declared read retry a lost Machine reply while preserving its typed cause', () => {
    const failureCause = { phase: 'plugin_action.machine_rpc', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
    const invocation = {
        status: 'failed', code: 'plugin_action_outcome_unknown', message: 'The Machine Action outcome is unknown',
        data: { failureCause, requestId: 'lost-machine-reply' },
    } as const;
    const project = (readOnly: boolean) => projectPluginActionRejectionV1(
        createPluginSurfaceActionFailureError(projectClientActionInvocationFailure(invocation, { readOnly }, {})),
        (key, fallback) => fallback ?? key,
    );

    expect(project(true)).toMatchObject({
        status: 'error', code: 'plugin_ui_action_read_failed', retryable: true, requestId: 'lost-machine-reply', failureCause,
    });
    expect(project(false)).toMatchObject({ status: 'outcomeUnknown', code: invocation.code, failureCause });
    expect(project(false)).not.toHaveProperty('retryable');
});

it.each([
    ['machine_content_key_unavailable', () => t('machineRequester.keyPending', { machine: t('machine.thisMachineInSentence') })],
    ['machine_manage_required', () => t('toolView.actionOutcome.cause.machineManageRequired')],
    ['upstream_unavailable', () => t('ui.pluginUi.actionReadFailed')],
    ['outcome_unknown', () => t('ui.pluginUi.actionReadFailed')],
    ['database_connection_unavailable', () => t('approvals.transientFailureTitle')],
] as const)('says why a retryable read failed (%s)', (errorCode, words) => {
    const failureCause = { phase: 'machine.rpc', errorClass: 'Error', errorCode, httpStatus: null } as const;
    const invocation = {
        status: 'failed', code: 'plugin_action_outcome_unknown', message: 'The Machine Action outcome is unknown',
        data: { details: { machineId: 'locked-machine' }, failureCause },
    } as const;
    const projected = projectPluginActionRejectionV1(
        createPluginSurfaceActionFailureError(projectClientActionInvocationFailure(invocation, { readOnly: true }, {})),
        (key, fallback) => fallback ?? key,
    );

    expect(projected).toMatchObject({
        status: 'error', code: 'plugin_ui_action_read_failed', retryable: true,
        details: { machineId: 'locked-machine' }, failureCause,
    });
    if (projected.status !== 'error') throw new Error('Expected the projected read failure');
    expect(presentActionExecutionFailure({ ok: false, errorCode: projected.code, message: projected.message,
        details: projected.details, failureCause: projected.failureCause }).reason).toBe(words());
});

it('lets a declared read retry when the Home did not answer, and keeps a write unsettled', () => {
    const failureCause = { phase: 'external_action.http.execute', errorClass: 'TypeError', errorCode: null, httpStatus: null } as const;
    const invocation = { status: 'failed', code: 'outcome_unknown', message: 'outcome_unknown', data: { failureCause } } as const;
    const project = (readOnly: boolean) => projectPluginActionRejectionV1(
        createPluginSurfaceActionFailureError(projectClientActionInvocationFailure(invocation, { readOnly }, {})),
        (key, fallback) => fallback ?? key,
    );

    expect(project(true)).toMatchObject({ status: 'error', code: 'plugin_ui_action_read_failed', retryable: true, failureCause });
    expect(project(false)).toMatchObject({ status: 'outcomeUnknown', code: invocation.code, failureCause });
});

it.each([
    { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' },
    { status: 'failed', code: 'plugin_action_current_intent_unavailable' },
    { status: 'unavailable', code: 'plugin_action_current_intent_rejected' },
    { status: 'failed', code: 'plugin_action_current_intent_rejected' },
] as const)('classifies a proven pre-handler client $status $code as refused', ({ status, code }) => {
    const outcome = projectClientActionInvocationFailure({ status,
        code, message: code,
        actionHandlerInvocation: 'notStarted' }, { readOnly: false }, {});
    expect(triageTaskWriteInvocationFailureV1(createPluginSurfaceActionFailureError(outcome)))
        .toMatchObject({ kind: 'refused', reason: code });
});

it('retains a host-proven preparation refusal before source invocation', () => {
    const code = 'plugin_action_current_intent_unavailable';
    const requestId = 'preparation-refusal-request';
    const outcome = clientActionPreparationFailure(createPluginActionHandlerNotStartedError({ code,
        details: { requestId } }));
    const payload = readPluginSurfaceHostApiErrorPayload(createPluginSurfaceActionFailurePayload(outcome));
    expect(payload).toMatchObject({ code, requestId });
    expect(triageTaskWriteInvocationFailureV1(createPluginSurfaceActionFailureError(outcome)))
        .toMatchObject({ kind: 'refused', reason: code });
});

it('keeps the admission comparison detail in the client refusal', () => {
    const detail = { currentIntentMismatch: { field: 'fingerprint_source' } };
    expect(projectClientActionInvocationFailure({ status: 'unavailable',
        code: 'plugin_action_current_intent_mismatch', message: 'plugin_action_current_intent_mismatch',
        data: { details: detail } }, { readOnly: false }, {})).toMatchObject({
        ok: false, code: 'unavailable', reason: 'plugin_action_current_intent_mismatch', details: detail,
    });
});

import { projectPluginActionFailure } from './actionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createPluginSurfaceActionFailurePayload } from './actionFailure';
import { t } from '@/text';

it('presents the authored unavailable Action refusal with its request ID', () => {
    const result = projectClientActionInvocationFailure({
        status: 'unavailable', code: 'credential_scope_denied', message: 'Choose another credential',
        data: { requestId: 'issued-unavailable-refusal', effectAttempted: false, remediation: { kind: 'retry' } },
    }, { readOnly: false }, {});
    const payload = readPluginSurfaceHostApiErrorPayload(createPluginSurfaceActionFailurePayload(result));
    expect(payload).toMatchObject({ message: 'Choose another credential', requestId: 'issued-unavailable-refusal', effectAttempted: false,
        remediation: { kind: 'retry' } });
    const presented = presentActionExecutionFailure({ ...result, errorCode: result.reason });
    expect(presented.reason).toContain('Choose another credential');
    expect(presented.technicalDetails).toContainEqual(expect.objectContaining({
        key: 'requestId', value: 'issued-unavailable-refusal',
    }));
});
import { readPluginSurfaceHostApiErrorPayload } from './createPluginSurfaceHostApi';

const typedRefusal = { errorCode: 'credential_scope_denied', error: 'Choose another credential',
    requestId: 'issued-refusal', effectAttempted: false,
    failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
    remediation: { kind: 'retry' }, details: { reason: 'credential_scope_denied' } } as const;

it.each(['plugin', 'client'] as const)('preserves %s refusal evidence and authored recovery through the presenter', placement => {
    const projected = placement === 'client'
        ? projectClientActionInvocationFailure({ status: 'failed', code: typedRefusal.errorCode,
            message: typedRefusal.error, data: { ...typedRefusal } }, { readOnly: false }, {})
        : projectPluginActionFailure({ ...typedRefusal, code: typedRefusal.errorCode, message: typedRefusal.error });
    expect(projected).toMatchObject({ code: typedRefusal.errorCode, requestId: typedRefusal.requestId,
        effectAttempted: false, failureCause: typedRefusal.failureCause, remediation: typedRefusal.remediation });
    const payload = readPluginSurfaceHostApiErrorPayload(createPluginSurfaceActionFailurePayload(projected));
    expect(payload).toMatchObject({ requestId: typedRefusal.requestId, effectAttempted: false,
        failureCause: typedRefusal.failureCause, remediation: typedRefusal.remediation });
    const presented = presentActionExecutionFailure({ ...projected, errorCode: projected.code });
    expect(presented.reason).toContain(typedRefusal.error);
    expect(presented.technicalDetails).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'requestId', value: typedRefusal.requestId }),
        expect.objectContaining({ key: 'causePhase', value: typedRefusal.failureCause.phase }),
        expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
    ]));
});

import { settlePluginSurfaceHostApiRequest } from './createPluginSurfaceHostApi';
import { PluginError } from '@happier-dev/plugin-sdk';
const opaqueDetails = { effectAttempted: false };
it.each([
    ['direct', { details: opaqueDetails }],
    ['authored', { data: { details: opaqueDetails } }],
] as const)('does not turn %s opaque details into evidence of an unattempted Action', (_placement, payload) => {
    const refusal = projectPluginActionFailure({ code: 'artifact_blob_stage_unavailable', ...payload });
    expect(refusal.details).toEqual(opaqueDetails);
    expect(refusal).not.toHaveProperty('effectAttempted');
});

it.each(['executeAction', 'readResource'] as const)('keeps a thrown typed refusal through settlement for %s', async method => {
    const response = await settlePluginSurfaceHostApiRequest({ version: 1, requestId: typedRefusal.requestId,
        method, surface: { pluginId: 'acme.preview', contributionId: 'preview', surfaceId: 'surface',
            placement: 'sessionPane', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] } },
        () => { throw new PluginError({ code: typedRefusal.errorCode, message: typedRefusal.error,
            details: { requestId: typedRefusal.requestId, effectAttempted: false }, effectAttempted: true,
            failureCause: typedRefusal.failureCause, remediation: typedRefusal.remediation }); });
    expect(response).toMatchObject({ kind: 'error', requestId: typedRefusal.requestId, payload: {
        code: typedRefusal.errorCode, failureCause: typedRefusal.failureCause, remediation: typedRefusal.remediation,
        effectAttempted: true, details: { requestId: typedRefusal.requestId, effectAttempted: false },
    } });
});
