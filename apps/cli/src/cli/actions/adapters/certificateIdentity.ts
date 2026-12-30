import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  AccountIdentityConnectActionInputV1Schema,
  AccountMtlsIdentityConnectChallengeV1Schema,
} from '@happier-dev/protocol/auth/accountSecurity';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import axios from '@/api/client/credentialAxios';
import { classifyActionTransportFailure } from '@/api/client/classifyServerEndpointError';
import { createExternalAuthProof } from '@/auth/externalAuthProof';
import { resolveCliHomeCertificateTarget } from '@/auth/resolveCliHomeCertificateTarget';
import { terminalText } from '@/cli/output/terminalText';
import { hasStoredSessionCredentialProvenance, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { describeActionSummaryPrompt } from '../approvalPrompt';

type CertificateClaim = { code: string; proof: string; purpose: 'account_identity_connect' | 'account_identity_replace' };

function refusal(code: string) {
  return { ok: false as const, error: code, errorCode: code };
}

export function createCliCertificateIdentityPorts(target: Readonly<{
  credentials: StoredCredentials;
  readCredentials: () => Promise<StoredCredentials | null>;
  serverId: string;
  serverIdentityId?: string;
  ordinaryEndpoint: string;
  /** The person already answered with `--yes`. */
  approve?: boolean;
  /** A terminal is there to ask in. */
  canAsk: boolean;
  isCurrentTarget: () => boolean;
}>): Pick<ActionExecutorDeps, 'accountIdentityConnectAction' | 'presentUserActionConfirmation'> {
  async function isCurrent() {
    return target.isCurrentTarget() && hasStoredSessionCredentialProvenance(target.credentials)
      && sameStoredCredentials(target.credentials, await target.readCredentials()) && target.isCurrentTarget();
  }
  const post = (url: string, body: unknown, signal?: AbortSignal) => axios.post<unknown>(url, body, {
    headers: { Authorization: `Bearer ${target.credentials.token}`, 'Content-Type': 'application/json' },
    maxRedirects: 0,
    signal,
    validateStatus: () => true,
  });

  let approvedClaim: CertificateClaim | undefined;
  let spent = false;
  async function prepareCertificateClaim(intent: 'connect' | 'replace', signal?: AbortSignal) {
    const expectedHome = target.serverIdentityId;
    if (!expectedHome) return refusal('connection_required');
    if (!await isCurrent()) return refusal('action_account_scope_changed');
    const destination = await resolveCliHomeCertificateTarget({
      serverId: target.serverId, serverIdentityId: expectedHome, signal,
    });
    if (destination.status !== 'ready') return {
      ...refusal('connection_required'),
      ...(destination.gatewayUrl ? { error: `connection_required: ${destination.gatewayUrl}`, details: { gatewayUrl: destination.gatewayUrl } } : {}),
    };
    const gateway = destination.applicationUrl;
    signal?.throwIfAborted();
    if (!await isCurrent()) return refusal('action_account_scope_changed');
    const purpose = `account_identity_${intent}` as const;
    const { proof, proofHash } = createExternalAuthProof();
    let response: Awaited<ReturnType<typeof post>>;
    try {
      response = await post(`${gateway}/v1/auth/mtls`, { purpose, proofHash }, signal);
    } catch {
      return refusal(signal?.aborted ? 'approval_canceled' : 'connection_required');
    }
    const challenge = AccountMtlsIdentityConnectChallengeV1Schema.safeParse(response.data);
    if (response.status !== 200 || !challenge.success) return certificateRefusal(response.data);
    if (challenge.data.intent !== intent) return refusal('certificate_identity_changed');
    if (!await isCurrent()) return refusal('action_account_scope_changed');
    return { claim: { code: challenge.data.pending, proof, purpose }, displayName: challenge.data.identity.displayName };
  }
  return {
    presentUserActionConfirmation: async ({ actionId, input, context }) => {
      if (!target.approve && !target.canAsk) throw createActionExecuteFailureError(refusal('action_interactive_review_required'));
      if (!await isCurrent()) return false;
      if (actionId === ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1) {
        if (target.approve) return true;
        const prompt = await describeActionSummaryPrompt(actionId, () => input, 'Disconnect this certificate?');
        return await promptConfirmYesNo(prompt, { default: 'no', signal: context.signal });
      }
      if (actionId !== ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1) return false;
      const parsed = AccountIdentityConnectActionInputV1Schema.safeParse(input);
      if (!parsed.success) return false;
      const result = await prepareCertificateClaim(parsed.data.intent, context.signal);
      if ('errorCode' in result) {
        if (result.errorCode === 'approval_canceled') return false;
        throw createActionExecuteFailureError(result);
      }
      if (!target.approve) {
        const name = terminalText(result.displayName ?? '').trim();
        const subject = name ? `the verified certificate for ${name}` : 'this verified certificate';
        const question = parsed.data.intent === 'replace'
          ? `Replace the linked certificate with ${subject}?` : `Link ${subject} to this Account?`;
        if (!await promptConfirmYesNo(question, { default: 'no', signal: context.signal })) return false;
      }
      approvedClaim = result.claim;
      return true;
    },
    accountIdentityConnectAction: async ({ input, signal }) => {
      if (spent) return refusal('certificate_link_failed');
      spent = true;
      let prepared = approvedClaim;
      approvedClaim = undefined;
      if (!prepared) {
        const result = await prepareCertificateClaim(input.intent, signal);
        if ('errorCode' in result) return result;
        prepared = result.claim;
      }
      if (prepared.purpose !== `account_identity_${input.intent}`) return refusal('certificate_identity_changed');
      if (!await isCurrent()) return refusal('action_account_scope_changed');
      signal?.throwIfAborted();
      try {
        const response = await post(`${target.ordinaryEndpoint}/v1/auth/mtls/claim`, prepared, signal);
        const body = readRecord(response.data);
        if (response.status === 200 && body.success === true && body.connected === true) return { connected: true };
        if (response.status < 300 || response.status >= 500) return refusal('outcome_unknown');
        return certificateRefusal(response.data);
      } catch (error) {
        const failure = classifyActionTransportFailure(error, {
          mutation: true, requestIssued: true, cancelled: signal?.aborted === true,
        });
        return refusal(failure ?? 'outcome_unknown');
      }
    },
  };
}

function certificateRefusal(value: unknown) {
  const error = readRecord(value)?.error;
  if (error === 'mtls-required') return refusal('certificate_required');
  if (error === 'identity-changed') return refusal('certificate_identity_changed');
  if (error === 'identity-unavailable' || error === 'not-eligible') return refusal('certificate_identity_unavailable');
  return refusal('certificate_link_failed');
}
