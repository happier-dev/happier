import { AccountSignInsListInputSchema, AccountSignInsRevokeInputSchema } from '../../../auth/accountSignIns.js';
import { ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1, ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1 } from '../../actionIds.js';
import type { PluginAccountDataEraseActionInputV1Schema } from '../../../plugins/data/accountEraseV1.js';
import { completeActionResult } from '../resultProjection.js';
import { ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1, ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1 } from '../../actionIds.js';
import { ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1 } from '../../actionIds.js';
import { ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1, ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1 } from '../../actionIds.js';
import type { AccountApiTokenApprovalProfileActionInputV1, AccountApiTokensCreateActionInputV1Schema, AccountApiTokensUpdateActionInputV1Schema } from '../../../auth/accountApiTokens.js';
import type { AccountEmailChangeRequestV1Schema, AccountPasswordChangeRequestV1Schema, AccountPasswordEnrollRequestV1Schema, AccountPasswordRemoveRequestV1Schema } from '../../../auth/accountSecurity.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import type { z } from '../../../zodRuntimePolicy.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';



export async function dispatchAccountSecurity(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'parsed' | 'ctx' | 'options'>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, parsed, ctx, options } = inv;

      if (actionId === ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1) {
        if (!deps.accountPasswordRequestAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountPasswordRequestAction({
          input: parsed.data as AdmittedActionInputById[typeof ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1) {
        if (!deps.accountSignInsListAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountSignInsListAction({
          input: parsed.data as z.infer<typeof AccountSignInsListInputSchema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1) {
        if (!deps.accountSignInsRevokeAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountSignInsRevokeAction({
          input: parsed.data as z.infer<typeof AccountSignInsRevokeInputSchema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1) {
        if (!deps.accountSignInsRevokeLegacyAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountSignInsRevokeLegacyAction({
          input: {},
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1) {
        if (!deps.accountTerminalsApproveAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult({ status: await deps.accountTerminalsApproveAction(ctx.signal) });
      }

      if (actionId === ACCOUNT_DEVICES_APPROVE_ACTION_ID_V1) {
        if (!deps.accountDevicesApproveAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult({ approved: await deps.accountDevicesApproveAction() });
      }

      if (actionId === 'account.plugins.data.erase') {
        if (!deps.accountPluginDataEraseAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountPluginDataEraseAction({
          input: parsed.data as z.infer<typeof PluginAccountDataEraseActionInputV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.sessions.signOutEverywhere') {
        if (!deps.accountSessionsSignOutEverywhereAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountSessionsSignOutEverywhereAction({
          input: parsed.data as AdmittedActionInputById['account.sessions.signOutEverywhere'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.apiTokens.create') {
        if (options?.approvedApiTokenExecution) {
          return await options.approvedApiTokenExecution.execute(parsed.data, ctx.signal);
        }
        if (!deps.accountApiTokensCreateAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountApiTokensCreateAction({
          input: parsed.data as z.infer<typeof AccountApiTokensCreateActionInputV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.apiTokens.list') {
        if (!deps.accountApiTokensListAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountApiTokensListAction({
          input: parsed.data as AdmittedActionInputById['account.apiTokens.list'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.encryption.automationTemplates.recover') {
        if (!deps.accountEncryptionAutomationTemplatesRecoverAction) {
          return { ok: false, errorCode: 'target_unavailable', error: 'Historical template recovery belongs to the invoking client; no client key custodian is available.' };
        }
        return completeActionResult(await deps.accountEncryptionAutomationTemplatesRecoverAction({
          input: {}, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1) {
        if (!deps.accountHostedWorkflowsSetAction) {
          return { ok: false, errorCode: 'target_unavailable', error: 'Only the app where the person makes this choice can change it.' };
        }
        return completeActionResult(await deps.accountHostedWorkflowsSetAction({
          input: parsed.data as AdmittedActionInputById['account.encryption.hostedWorkflows.set'], context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === 'account.encryption.historicalKey.forget') {
        if (!deps.accountHistoricalEncryptionKeyForgetAction) {
          return { ok: false, errorCode: 'target_unavailable', error: 'Historical credentials belong to the invoking client; no client credential custodian is available.' };
        }
        return completeActionResult(await deps.accountHistoricalEncryptionKeyForgetAction({
          input: {}, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1
        || actionId === ACCOUNT_API_TOKENS_APPROVAL_PROFILE_RETRY_ACTION_ID_V1) {
        if (!deps.accountApiTokenApprovalProfileAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountApiTokenApprovalProfileAction({
          kind: actionId === ACCOUNT_API_TOKENS_APPROVAL_PROFILE_BIND_ACTION_ID_V1 ? 'bind' : 'retry',
          input: parsed.data as AccountApiTokenApprovalProfileActionInputV1, context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === 'account.apiTokens.update') {
        if (!deps.accountApiTokensUpdateAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        return completeActionResult(await deps.accountApiTokensUpdateAction({
          input: parsed.data as z.infer<typeof AccountApiTokensUpdateActionInputV1Schema>, context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === 'account.apiTokens.revoke') {
        if (!deps.accountApiTokensRevokeAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountApiTokensRevokeAction({
          input: parsed.data as AdmittedActionInputById['account.apiTokens.revoke'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.apiTokens.revokeAll') {
        if (!deps.accountApiTokensRevokeAllAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountApiTokensRevokeAllAction({
          input: parsed.data as AdmittedActionInputById['account.apiTokens.revokeAll'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      // Lane 02 Account Security family. Each row declares its explicit domain
      // transport; the host below owns reachability to one exact Home/Account
      // while the Home transaction retains authentication, authorization,
      // validation, rate limits, encryption, and transaction ownership.
      if (actionId === 'account.identity.connect') {
        if (!deps.accountIdentityConnectAction) {
          return { ok: false, errorCode: 'connection_required', error: 'Certificate connection requires a client with access to the verified Home and personal certificate.' };
        }
        return completeActionResult(await deps.accountIdentityConnectAction({
          input: parsed.data as AdmittedActionInputById['account.identity.connect'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        }));
      }

      if (actionId === 'account.security.get') {
        if (!deps.accountSecurityGetAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountSecurityGetAction({
          input: parsed.data as AdmittedActionInputById['account.security.get'],
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.password.enroll') {
        if (!deps.accountPasswordEnrollAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountPasswordEnrollAction({
          input: parsed.data as z.infer<typeof AccountPasswordEnrollRequestV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.password.change') {
        if (!deps.accountPasswordChangeAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountPasswordChangeAction({
          input: parsed.data as z.infer<typeof AccountPasswordChangeRequestV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.password.remove') {
        if (!deps.accountPasswordRemoveAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountPasswordRemoveAction({
          input: parsed.data as z.infer<typeof AccountPasswordRemoveRequestV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }

      if (actionId === 'account.email.change.request') {
        if (!deps.accountEmailChangeRequestAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.accountEmailChangeRequestAction({
          input: parsed.data as z.infer<typeof AccountEmailChangeRequestV1Schema>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return completeActionResult(result);
      }
  return null;
}
