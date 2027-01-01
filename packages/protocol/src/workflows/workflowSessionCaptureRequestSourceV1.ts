import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { readVerifiedSessionFollowHumanInputOriginalV1 } from '../sessions/follow/sessionFollowOriginalV1.js';
import { readSessionInputAuthorityV1, readSessionMessageProvenanceV1, SessionInputAdmissionReceiptV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { findSessionRollbackRange, readSessionRollbackRangesV1FromMetadata } from '../sessions/metadata/sessionRollbackRangesV1.js';
import type { SessionMessagesPageV1 } from '../sessions/messages/sessionMessagesPageV1.js';
import { projectTranscriptBodySemanticContent } from '../sessions/messages/transcriptBodySemanticProjection.js';

type SessionCaptureRequestSource = Readonly<{
  sessionId: string;
  ownerAccountId: string;
  requesterAccountId: string;
  row: SessionMessagesPageV1['messages'][number];
  opened: unknown;
  agentTarget?: AgentExecutionTargetV1 | null;
}>;

/** A role label alone cannot establish that the requesting person authored this input. */
export function projectOwnSessionCaptureRequestV1(input: SessionCaptureRequestSource) {
  const { row, opened, agentTarget } = input;
  if (row.messageRole !== 'user' || row.sidechainId != null) return null;
  const meta = readRecord(opened).meta;
  const verified = readVerifiedSessionFollowHumanInputOriginalV1({ ...input, meta });
  if (verified?.authorAccountId !== input.requesterAccountId && !isOwnMachineAdmittedRequest(input, meta, verified !== null)) return null;
  const content = projectTranscriptBodySemanticContent(opened);
  if (content?.kind !== 'user_message' || !content.text || content.sidechainId) return null;
  return { id: `request:${row.id}`, kind: 'request' as const, title: 'Request', requestText: content.text,
    ...(agentTarget ? { actor: { kind: 'agent' as const, agentTarget } } : {}),
    outcome: 'submitted', order: row.seq, dependsOnIds: [] };
}

function isOwnMachineAdmittedRequest(input: SessionCaptureRequestSource, meta: unknown, verifiedHumanOriginal: boolean): boolean {
  // Ordinary Home transcript reads redact the sender proof from the Machine receipt and project its verified author here.
  if (input.row.accountActor?.accountId !== input.requesterAccountId) return false;
  const receipt = SessionInputAdmissionReceiptV1Schema.safeParse(input.row.inputAdmissionReceipt);
  if (!receipt.success || receipt.data.issuer !== 'authenticatedMachine'
    || receipt.data.admittedTarget?.sessionId !== input.sessionId || receipt.data.admittedTarget.accountId !== input.ownerAccountId) return false;
  if (verifiedHumanOriginal) return true;

  // Original Person Action Send uses the host sessionAction producer even though a present person supplied its text.
  const authority = readSessionInputAuthorityV1(meta, 'stored');
  const provenance = readSessionMessageProvenanceV1(meta, 'stored');
  return authority?.producer === 'sessionAction' && authority.caller?.kind === 'host'
    && !authority.sourceSession && !authority.sourceAuthority && !authority.returnedAnswer
    && !authority.followDeliveryV1 && !authority.discussionAddressing
    && provenance?.kind === 'host' && provenance.producer === 'sessionAction';
}

/** The Session owner supplies exact rows and the matching content opener. */
export async function readSelectedOwnSessionCaptureRequestsV1(input: Omit<SessionCaptureRequestSource, 'row' | 'opened'> & Readonly<{
  metadata: unknown;
  messageIds: readonly string[];
  readMessage(messageId: string): Promise<SessionCaptureRequestSource['row'] | undefined>;
  openMessage(row: SessionCaptureRequestSource['row']): unknown | Promise<unknown>;
}>) {
  const ranges = readSessionRollbackRangesV1FromMetadata(input.metadata)?.ranges ?? [];
  const items: NonNullable<ReturnType<typeof projectOwnSessionCaptureRequestV1>>[] = [];
  for (const id of input.messageIds) {
    const row = await input.readMessage(id);
    const item = row && !findSessionRollbackRange(row.seq, ranges)
      ? projectOwnSessionCaptureRequestV1({ ...input, row, opened: await input.openMessage(row) }) : null;
    if (!item) {
      const errorCode = 'session_transcript_content_unavailable';
      return { ok: false as const, error: errorCode, errorCode };
    }
    items.push(item);
  }
  return { kind: 'session_sources' as const, items };
}
