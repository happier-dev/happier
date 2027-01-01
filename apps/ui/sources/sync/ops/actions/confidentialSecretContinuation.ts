import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { RunBrowserSecretFillRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { SecretFillRefusalCodeV1Schema } from '@happier-dev/protocol/computer/v1';
import { isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestStatus';
import { PrivateSecretContinuationV1Schema, PrivateActionInputContinuationV1Schema, type PrivateSecretContinuationV1,
  type PrivateActionInputContinuationV1, type PrivateConfidentialContinuationV1 } from '@happier-dev/protocol/approvals/privateSecretContinuationV1';
import { ActionExecuteResultSchema, projectUnexpectedActionFailureV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SecretFillSettlementV1Schema, type SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { captureLazyActionAccountContext } from './actionAccountContext';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1, type SavedSecretVaultTargetV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { randomUUID } from '@/platform/randomUUID';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { createSavedSecretComputerInContext, readSavedSecretValuesInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { carriedAskForeignCustodyInput } from './targetActionApprovalReplay';
import { scopedHomeActionExecutor } from './scopedHomeActionExecutor';

export type ConfidentialSecretContinuationResult = Readonly<{
  fill: SecretFillSettlementV1;
  remember: 'not_requested' | 'saved' | 'failed' | 'unknown' | 'canceled';
}>;

type ConfidentialContinuationContext = Readonly<{
  scope: AccountSettingsScope;
  /** Immutable reviewed Home identity, never inferred from a local profile alias. */
  expectedServerIdentityId?: string | null;
  isCurrent: () => boolean;
  signal?: AbortSignal;
}>;

type PrivateDispatchResult = Readonly<{ kind: 'received'; result: unknown }>
  | Readonly<{ kind: 'refused'; code: 'approval_changed' | 'target_unavailable' }>
  | Readonly<{ kind: 'canceled' }>
  | Readonly<{ kind: 'unknown' }>;

/**
 * The secret this person's own Agent asked for on another person's computer: their signed approval, and beside it,
 * sealed, only the value. This device opens a saved secret, so that computer never does. Null on an own computer.
 */
async function answerSecretOnAnotherPersonsMachine(account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>,
  continuation: PrivateActionInputContinuationV1, signal: AbortSignal | undefined, onDispatched: () => void): Promise<ActionExecuteResult | null> {
  const { artifactId, machineId } = continuation;
  const input = { artifactId, decision: 'approve', ...(account.serverIdentityId ? { serverIdentityId: account.serverIdentityId } : {}) };
  const refused = (code: string) => ({ ok: false as const, errorCode: code, error: code, effectAttempted: false });
  return await executeOriginalAccountMachineAction({ account, machineId, actionId: 'approval.request.decide', requestId: randomUUID(),
    input, foreignTargetOnly: true, onTransportIssued: onDispatched, ...(signal ? { signal } : {}),
    foreignCustodyInput: async (signal, custodianAccountId) => {
      const choice = continuation.choices[0]?.choice;
      if (!choice) return refused('approval_changed');
      let value: string;
      if (choice.kind === 'once') value = choice.value;
      else {
        const secret = (await readSavedSecretValuesInContext(account, [choice.ref],
          createSavedSecretComputerInContext(account, custodianAccountId, signal), signal)).get(choice.ref);
        if (!secret) return refused('saved_secret_unavailable');
        if (!secret.sendable) return refused('saved_secret_forbidden');
        value = secret.value;
      }
      const carried = await carriedAskForeignCustodyInput(account, artifactId, input,
        { actionId: continuation.actionId, input: continuation.request })(signal);
      return carried && 'ok' in carried ? carried : { ...(carried ?? { input }), secretAnswer: { value } };
    } });
}

/**
 * That computer can't write to this person's Session, so this device tells the Agent, as after every other approval there:
 * deciding a finished request again only sends its recorded answer. How that went is kept with the request. While it
 * isn't finished (the computer refused, or nobody knows yet), deciding would approve it anew without its secret.
 */
async function sendRecordedAnswer(account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>,
  scope: AccountSettingsScope, artifactId: string): Promise<void> {
  try {
    const request = await account.fetchArtifact(artifactId, { fresh: true, prepareRecipientKeys: false });
    if (!isApprovalRequestV2TerminalStatus(request?.header?.approvalStatus)) return;
    await scopedHomeActionExecutor(scope)('approval.request.decide', { artifactId, decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: scope.serverId });
  } catch { /* The secret is there either way; sending never replaces that answer. */ }
}

/** Account capture and private transport have one policy for both continuation forms. */
async function dispatchConfidentialContinuation(continuation: PrivateConfidentialContinuationV1,
  input: ConfidentialContinuationContext): Promise<PrivateDispatchResult> {
  let dispatched = false;
  let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
  try {
    const target = 'kind' in continuation ? continuation : continuation.request;
    if (input.signal?.aborted || !input.isCurrent()) return { kind: 'canceled' };
    try {
      account = await captureLazyActionAccountContext(input.scope.serverId, input.signal);
      const expectedIdentity = input.expectedServerIdentityId?.trim() || null;
      if (account.accountId !== input.scope.accountId || account.serverId !== input.scope.serverId
        || (expectedIdentity && account.serverIdentityId !== expectedIdentity)
        || (target.serverId !== input.scope.serverId
          && (!expectedIdentity || account.serverIdentityId !== expectedIdentity))) {
        return { kind: 'refused', code: 'approval_changed' };
      }
      const encryption = await account.resolveAccountEncryption();
      account.assertCurrent();
      if (encryption.accountMode !== continuation.accountEncryptionMode) {
        return { kind: 'refused', code: 'approval_changed' };
      }
      if (!input.isCurrent()) return { kind: 'canceled' };
    } catch {
      return input.signal?.aborted || !input.isCurrent()
        ? { kind: 'canceled' } : { kind: 'refused', code: 'target_unavailable' };
    }
    try {
      const runFill = !('kind' in continuation) && continuation.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
        ? RunBrowserSecretFillRequestV1Schema.safeParse(continuation.request).data : undefined;
      if (runFill && !('kind' in continuation)) {
        const { artifactId, requestId, choice } = continuation;
        if (choice.kind !== 'saved') return { kind: 'received', result: { status: 'refused', code: 'saved_secret_forbidden' } };
        const decision = { artifactId, decision: 'approve', serverIdentityId: runFill.serverId };
        const refused = (code: string) => ({ ok: false as const, errorCode: code, error: code, effectAttempted: false });
        const decidingAccount = account;
        const result = await executeOriginalAccountMachineAction({
          account, machineId: runFill.machineId, actionId: 'approval.request.decide', requestId: randomUUID(),
          input: decision, authority: 'present_user',
          invocation: { caller: { kind: 'host' }, authority: 'present_user', surface: 'ui' },
          ...(input.signal ? { signal: input.signal } : {}),
          onTransportIssued: () => { dispatched = true; },
          foreignCustodyInput: carriedAskForeignCustodyInput(account, artifactId, decision,
            { actionId: continuation.actionId, input: continuation.request }),
          browserFillAnswer: { request: runFill, artifactId, requestId, async readValue(custodianAccountId) {
            if (!input.isCurrent()) return refused('approval_changed');
            const computer = createSavedSecretComputerInContext(decidingAccount, custodianAccountId, input.signal);
            const secret = (await readSavedSecretValuesInContext(decidingAccount, [choice.ref], computer, input.signal,
              choice.revision === null ? undefined : new Map([[choice.ref, choice.revision]]))).get(choice.ref);
            if (!secret) return refused('saved_secret_unavailable');
            return secret.sendable ? secret.value : refused('saved_secret_forbidden');
          } },
        });
        if (result.ok) return { kind: 'received', result: result.result };
        if (result.errorCode === 'cancelled') return { kind: 'canceled' };
        const code = SecretFillRefusalCodeV1Schema.safeParse(result.errorCode);
        return { kind: 'received', result: { status: 'refused',
          code: code.success ? code.data : result.errorCode === 'invalid_parameters' || result.errorCode === 'unsupported_action'
            ? 'field_verification_unsupported' : result.errorCode === 'approval_stale' || result.errorCode === 'approval_not_open'
              ? 'approval_changed' : 'target_unavailable' } };
      }
      const answered = 'kind' in continuation && continuation.actionId === SECRET_REQUEST_ACTION_ID_V1
        ? await answerSecretOnAnotherPersonsMachine(account, continuation, input.signal, () => { dispatched = true; }) : null;
      if (answered) {
        if (dispatched) await sendRecordedAnswer(account, input.scope, continuation.artifactId);
        return { kind: 'received', result: answered };
      }
      const result = await machineRpcWithServerScope<unknown, PrivateConfidentialContinuationV1>({
        machineId: target.machineId, serverId: input.scope.serverId,
        accountId: input.scope.accountId, method: RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE,
        payload: continuation, signal: input.signal, onDispatched: () => { dispatched = true; },
        // Setup stays bounded; admitted delivery follows the human caller's lifetime.
        operationTimeoutMs: null,
        ...(continuation.accountEncryptionMode === 'e2ee' ? { requireEncryptedPayload: true as const } : {}),
      });
      return { kind: 'received', result };
    } catch (error) {
      return dispatched || readRpcRequestDisposition(error) === 'outcomeUnknown'
        ? { kind: 'unknown' }
        : input.signal?.aborted ? { kind: 'canceled' }
          : { kind: 'refused', code: 'target_unavailable' };
    }
  } finally {
    account?.dispose();
  }
}

type SavedSecretCreated = ReturnType<typeof PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create']['parse']>;
type RememberResult = Readonly<{ status: 'saved'; saved: SavedSecretCreated }>
  | Readonly<{ status: Exclude<ConfidentialSecretContinuationResult['remember'], 'saved'> }>;

/** Remember is a separate explicit mutation after consumption; it never retries the effect. */
async function rememberOnceValue(input: ConfidentialContinuationContext, value: string, nameRaw: string,
  storeIn?: SavedSecretVaultTargetV1): Promise<RememberResult> {
  if (input.signal?.aborted || !input.isCurrent()) return { status: 'canceled' };
  const name = nameRaw.trim();
  if (!name) return { status: 'failed' };
  try {
    const created = await runTeamAction({
      scope: input.scope, actionId: 'secrets.create', input: { name, kind: 'apiKey', value, ...(storeIn ? { storeIn } : {}) },
      parse: value => PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(value),
      approval: 'surface_confirmed', signal: input.signal,
    });
    return created.kind === 'succeeded' ? { status: 'saved', saved: created.value }
      : { status: created.failure.kind === 'outcome_unknown' ? 'unknown' : 'failed' };
  } catch (error) {
    return { status: input.signal?.aborted || !input.isCurrent() ? 'canceled'
      : error !== null && typeof error === 'object'
        && Reflect.get(error, 'code') === 'outcome_unknown' ? 'unknown' : 'failed' };
  }
}

/** The human prompt owns this mutable operand and clears its input when this returns. */
export async function continueConfidentialSecretFill(input: ConfidentialContinuationContext & Readonly<{
  continuation: PrivateSecretContinuationV1;
  /** Omitted by default. Never inferred from the fill choice. */
  remember?: Readonly<{ name: string; storeIn?: SavedSecretVaultTargetV1 }>;
}>): Promise<ConfidentialSecretContinuationResult> {
  let continuation: PrivateSecretContinuationV1 | null = null;
  let remember: ConfidentialSecretContinuationResult['remember'] = 'not_requested';
  try {
    const parsed = PrivateSecretContinuationV1Schema.safeParse(input.continuation);
    if (!parsed.success) return { fill: { status: 'refused', code: 'approval_changed' }, remember };
    continuation = parsed.data;
    const dispatched = await dispatchConfidentialContinuation(continuation, input);
    let fill: SecretFillSettlementV1;
    if (dispatched.kind === 'received') {
      const settlement = SecretFillSettlementV1Schema.safeParse(dispatched.result);
      fill = settlement.success ? settlement.data : { status: 'unknown', code: 'delivery_unknown' };
    } else {
      fill = dispatched.kind === 'refused' ? { status: 'refused', code: dispatched.code }
        : dispatched.kind === 'canceled' ? { status: 'canceled', code: 'canceled' }
          : { status: 'unknown', code: 'delivery_unknown' };
    }
    if (input.remember && continuation.choice.kind === 'once' && fill.status === 'filled') {
      remember = (await rememberOnceValue(input, continuation.choice.value, input.remember.name, input.remember.storeIn)).status;
    }
    return { fill, remember };
  } finally {
    if (continuation?.choice.kind === 'once') continuation.choice.value = '';
    if (input.continuation.choice.kind === 'once') input.continuation.choice.value = '';
    continuation = null;
  }
}

export type ConfidentialActionInputsContinuationResult = Readonly<{
  execution: ActionExecuteResult;
  /** This device stopped before dispatch, so the request is untouched. A Machine's own answer never sets it, whatever its code. */
  notSent?: true;
  remember: readonly (Readonly<{ path: string }> & RememberResult)[];
}>;

/** Supplies every declared secret input privately to its already-admitted consuming Action. */
export async function continueConfidentialActionInputs(input: ConfidentialContinuationContext & Readonly<{
  continuation: PrivateActionInputContinuationV1;
  remember?: readonly Readonly<{ path: string; name: string; storeIn?: SavedSecretVaultTargetV1 }>[];
}>): Promise<ConfidentialActionInputsContinuationResult> {
  let continuation: PrivateActionInputContinuationV1 | null = null;
  const remember: Array<Readonly<{ path: string }> & RememberResult> = input.continuation.choices.map(({ path }) => ({ path, status: 'not_requested' }));
  const failure = (code: string): ActionExecuteResult => ({ ok: false, errorCode: code, error: code });
  try {
    const parsed = PrivateActionInputContinuationV1Schema.safeParse(input.continuation);
    if (!parsed.success) return { execution: failure('approval_changed'), remember };
    continuation = parsed.data;
    const dispatched = await dispatchConfidentialContinuation(continuation, input);
    let execution: ActionExecuteResult;
    if (dispatched.kind === 'received') {
      const result = ActionExecuteResultSchema.safeParse(dispatched.result);
      execution = result.success ? result.data : projectUnexpectedActionFailureV1(null);
    } else {
      execution = dispatched.kind === 'unknown' ? projectUnexpectedActionFailureV1(null)
        : failure(dispatched.kind === 'canceled' ? 'approval_canceled' : dispatched.code);
    }
    if (execution.ok && input.remember) {
      const choices = new Map(input.remember.map(entry => [entry.path, entry]));
      const tasks: Promise<void>[] = [];
      for (const [index, entry] of continuation.choices.entries()) {
        const choice = choices.get(entry.path);
        if (choice !== undefined && entry.choice.kind === 'once') {
          const value = entry.choice.value;
          tasks.push(rememberOnceValue(input, value, choice.name, choice.storeIn).then(result => {
            remember[index] = { path: entry.path, ...result };
          }));
        }
      }
      await Promise.all(tasks);
    }
    return { execution, ...(dispatched.kind === 'refused' ? { notSent: true as const } : {}), remember };
  } finally {
    for (const entry of continuation?.choices ?? []) if (entry.choice.kind === 'once') entry.choice.value = '';
    for (const entry of input.continuation.choices) if (entry.choice.kind === 'once') entry.choice.value = '';
    continuation = null;
  }
}
