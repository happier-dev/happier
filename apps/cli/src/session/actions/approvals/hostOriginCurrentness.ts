import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { bindSessionStateFieldBasisToApprovalInputV1 } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import { isExternalActionRootHostChildOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MachineInstallationPublicKeySchema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { readExternalActionInstalledMachine } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';

/** CLI and saved-profile MCP share host approval custody. Exact daemon replay
 * keeps its existing currentness callback; this host never substitutes for it. */
export function createHostApprovalOriginCurrentness(params: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverApiUrl: string;
  resolveServerFeaturesSnapshot(): CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
  checkDaemonOrigin?: NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>;
}>): NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']> {
  return async args => {
    if (resolveApprovalExecutor(args.request).kind === 'daemon') return await params.checkDaemonOrigin?.(args) ?? false;
    // Account/client proposals belong to the deciding Account, not the old
    // runner. The signature authenticates unchanged proposal provenance.
    const { origin, request, signal } = args;
    if (origin.accountId !== undefined && origin.accountId !== readAccountIdFromToken(params.credentials.token)) return false;
    const authorization = origin.externalActionExecutionAuthorization;
    const { machineId, target, externalActionInputSignature: signature } = origin;
    const signed = authorization && machineId && target && signature ? { authorization, machineId, target, signature } : undefined;
    if (authorization && (request.v !== 2 || !signed
      || origin.actionId !== request.actionId
      || (authorization.binding.actionId !== request.actionId && authorization.binding.actionId !== 'approval.request.create'
        // The origin owner admits a host child step under its root; its own
        // installation signature below binds the child Action and operands.
        && !isExternalActionRootHostChildOriginV1(origin, authorization.binding))
      || (origin.caller.kind === 'session' ? request.createdBy.sessionId !== origin.caller.sessionId
        : origin.caller.kind !== 'host'))) return false;
    if (signal?.aborted) return false;
    // Only the recorded daemon can recheck its signed Home root and live
    // custody; approved-Artifact replay does that before the effect.
    const sourcePromise = signed
      ? readExternalActionInstalledMachine({ serverHttpBaseUrl: params.serverApiUrl,
        machineId: signed.machineId, headers: { Authorization: `Bearer ${params.credentials.token}` }, ...(signal ? { signal } : {}) })
      : undefined;
    sourcePromise?.catch(() => undefined);
    const snapshot = await params.resolveServerFeaturesSnapshot();
    if (signal?.aborted) return false;
    if (snapshot?.status === 'error' && snapshot.reason === 'response_status' && snapshot.httpStatus === 429) {
      const retryAfterMs = snapshot.retryLater?.retryAfterMs;
      throw createActionExecuteFailureError({
        ok: false, errorCode: 'rate_limited', effectAttempted: false,
        error: 'Home is rate limiting approval checks. Wait briefly, then try again.',
        ...(retryAfterMs === undefined ? {} : { details: { retryAfterMs } }),
      });
    }
    if (!snapshot || snapshot.status !== 'ready' || snapshot.provenance !== 'authenticated'
      || (origin.serverIdentityId ? origin.serverIdentityId !== snapshot.features.capabilities.serverIdentity.serverIdentityId
        : origin.serverId !== params.serverId)) return false;
    if (!signed) return true;
    const source = await sourcePromise;
    if (!source?.installationPublicKey || source.installationId !== signed.authorization.binding.installationId) return false;
    const publicKey = decodeBase64(source.installationPublicKey, 'base64');
    if (encodeBase64(publicKey, 'base64') !== source.installationPublicKey
      || !MachineInstallationPublicKeySchema.safeParse(encodeBase64(publicKey, 'base64url')).success) return false;
    const current = verifyExternalActionApprovalInputV1({ authorizationToken: signed.authorization.token,
      actionId: request.actionId, target: signed.target,
      input: bindSessionStateFieldBasisToApprovalInputV1(request.actionId, request.actionArgs, request.preview),
      ...(request.v === 2 && request.requesterConfirmation ? { requesterConfirmation: request.requesterConfirmation } : {}),
      signature: signed.signature, publicKey });
    if (!current) args.reportStale?.('credential_changed');
    return current;
  };
}
