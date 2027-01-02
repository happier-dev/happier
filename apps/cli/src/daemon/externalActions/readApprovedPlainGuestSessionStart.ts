import { readConfirmedRequesterDisclosureV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readApprovingPersonV1, isApprovalRequestExecutionApproved } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

export function matchApprovedPlainGuestSessionStart(
  ask: ApprovalRequestV2,
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountId' | 'custodianAccountId' | 'serverIdentityId' | 'requestId' | 'target'>,
  input: unknown,
) {
  const origin = ask.executionOriginV1;
  const disclosure = readConfirmedRequesterDisclosureV1(ask.preview);
  if (ask.status !== 'executing' || !isApprovalRequestExecutionApproved(ask)
    || readApprovingPersonV1(ask)?.accountId !== binding.accountId || origin.accountId !== binding.accountId
    || ask.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || origin.actionId !== ask.actionId
    || origin.serverIdentityId !== binding.serverIdentityId || origin.requestId !== binding.requestId
    || origin.target?.kind !== 'machine' || binding.target.kind !== 'machine'
    || origin.target.machineId !== binding.target.machineId
    || disclosure?.custodianAccountId !== binding.custodianAccountId || disclosure.effectiveAccessClass !== 'full'
    || origin.authority === 'present_user' || origin.caller.kind !== 'session' || origin.agentStartWorkDepth === undefined) return null;
  const manager = SessionSpawnNewMachineActionInputV2Schema.shape.manager.safeParse(readRecord(input).manager);
  if (!manager.success) return null;
  return { sessionId: origin.caller.sessionId, leadSessionId: manager.data?.sessionId ?? origin.caller.sessionId,
    workDepth: origin.agentStartWorkDepth };
}

export async function readApprovedPlainGuestSessionStart(args: Readonly<{
  binding: ExternalActionExecutionAuthorizationBindingV1;
  artifactId: string;
  requester: NonNullable<ReturnType<typeof readRequesterAccountActionContext>>;
  input: unknown;
  signal?: AbortSignal;
}>): Promise<Readonly<{ sessionId: string; workDepth: number }> | null> {
  const { binding, artifactId, requester, signal } = args;
  const { credentials, serverHttpBaseUrl } = requester;
  return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const store = createCliApprovalsArtifactStore({ credentials, serverHttpBaseUrl,
      getAccountEncryptionMode: async () => requester.accountEncryptionCurrentness.mode });
    const parsed = ApprovalRequestV2Schema.safeParse(await store.approvalsGet({
      artifactId, serverId: binding.serverIdentityId,
    }));
    if (!parsed.success) return null;
    const start = matchApprovedPlainGuestSessionStart(parsed.data, binding, args.input);
    if (!start) return null;
    // The approval owns the admitted depth. An existing lead can only raise its floor.
    const lead = await fetchSessionById({ reason: 'session-action', token: credentials.token,
      sessionId: start.leadSessionId, signal });
    if (typeof lead?.workDepth !== 'number') return null;
    return { sessionId: start.sessionId, workDepth: Math.max(start.workDepth, lead.workDepth) };
  });
}
