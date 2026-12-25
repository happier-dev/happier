import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveWorkflowStepSessionSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { listSessionMarkers } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';

/** The one Session a step of an encrypted guest's Run can have. Its id comes from the Run key, so the Home can't name another. */
export function deriveHeldWorkflowStepSessionId(runDataKey: Uint8Array, creationKey: string): string {
  const id = Buffer.from(deriveWorkflowStepSessionSeedV1(runDataKey, creationKey, 'session-id', 16)).toString('hex');
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

/**
 * Whether a start's name is a step of the definition this computer opened for the Run. The step loop recorded that step
 * itself before it asked for a Session; a name it never recorded, or a block the definition doesn't have, starts nothing.
 */
export function isAcceptedWorkflowStep(input: Readonly<{
  runId: string;
  creationKey: string;
  materializedLeaves: readonly Pick<WorkflowMaterializedLeafV1, 'kind' | 'blockId'>[];
  readRecordedStep: (recordId: string) => Readonly<{ progress: Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'invocationPath'> }> | undefined;
}>): boolean {
  const prefix = `workflow:${input.runId}:`;
  const progress = input.creationKey.startsWith(prefix) ? input.readRecordedStep(input.creationKey.slice(prefix.length))?.progress : undefined;
  return progress?.blockKind === 'step'
    && input.materializedLeaves.some(leaf => leaf.kind === 'step' && leaf.blockId === progress.invocationPath.blockId);
}

/** Whether this is the Session that exactly this step of the held Run started on this computer. */
export function isHeldWorkflowStepSession(heldRun: NonNullable<StoredCredentials['heldWorkflowRun']>, sessionId: string, creationKey: string): boolean {
  const runDataKey = decodeBase64(heldRun.birth.runDataKey);
  const expected = deriveHeldWorkflowStepSessionId(runDataKey, creationKey);
  runDataKey.fill(0);
  return expected === sessionId;
}

/**
 * The accounts a step's Agent starts with. This computer cannot read an encrypted guest's Settings, so where the step
 * names none, the default the guest's device sent along with the Run stands in.
 */
export function readHeldWorkflowStepAccounts(credentials: StoredCredentials | undefined,
  selection: Readonly<{ agentTarget?: AgentExecutionTargetV1 | null; connectedServices?: ConnectedServiceBindingsV2 | null }>): ConnectedServiceBindingsV2 | null | undefined {
  return selection.connectedServices !== undefined || !selection.agentTarget ? selection.connectedServices
    : credentials?.heldWorkflowRun?.birth.signIns?.defaultsByAgentTargetKey[buildBackendTargetKeyV2(selection.agentTarget)];
}

/**
 * Where a running step Session of an encrypted guest's Run works. Once the guest's App has taken over the Session's
 * private facts only the guest can open them, so this computer reads what it recorded itself when it started the Session.
 */
async function readHeldWorkflowStepSessionMetadata(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  /** The step that must have started the Session. Without it, only a caller that opened the Session with a key derived from the Run key may ask. */
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  const { credentials: { heldWorkflowRun, token }, sessionId, creationKey } = input;
  if (!heldWorkflowRun) return null;
  if (creationKey !== undefined && !isHeldWorkflowStepSession(heldWorkflowRun, sessionId, creationKey)) return null;
  const accountId = readAccountIdFromToken(token);
  const marker = (await listSessionMarkers()).find(({ happySessionId, scopedSessionRequester }) => happySessionId === sessionId
    && scopedSessionRequester !== undefined && scopedSessionRequester.attribution.accountId === accountId);
  const metadata: unknown = marker?.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : null;
}

/** A Session's private facts for these credentials: this computer's own record for an encrypted guest's Run, the Session's otherwise. */
export async function readSessionOwnerMetadata(input: Parameters<typeof tryDecryptSessionOwnerMetadataView>[0] & Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  creationKey?: string;
}>): Promise<Record<string, unknown> | null> {
  return input.credentials.heldWorkflowRun ? await readHeldWorkflowStepSessionMetadata(input) : tryDecryptSessionOwnerMetadataView(input);
}
