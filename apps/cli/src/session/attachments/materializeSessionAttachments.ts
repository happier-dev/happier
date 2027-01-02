import type { ComposerStagedAttachmentsV1, OrdinaryAttachmentClaimantV1 } from '@happier-dev/protocol/runtime/input/composerContentV1';
import type { ComposerMediaStageStore, ScheduledAttachmentFile } from '@/transfers/staging/composerMediaStageStore';
import type { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import type { AttachmentPayloadV1 } from '@happier-dev/protocol/transfers/attachments/attachmentPayloadV1';
import type { RpcHandlerInvoker } from '@/api/rpc/types';
import type { projectRawIngressSessionAttachmentsV1 } from './projectRawIngressSessionAttachmentsV1';
import { projectRawIngressSessionAttachmentsV1 as projectIssuedAttachments } from './projectRawIngressSessionAttachmentsV1';
import { uploadBytesViaLocalRpc } from '@/transfers/rpc/uploadComposerMediaStageViaLocalRpc';
import { SessionAttachmentHandleV1Schema, type SessionAttachmentHandleV1 } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { normalizeAttachmentRelativePathV1, sanitizeAttachmentFileName } from '@happier-dev/protocol/transfers/attachments/attachmentPathV1';
import { createHash, randomUUID } from 'node:crypto';

type MaterializeContext = Readonly<{
  sessionId: string;
  messageLocalId: string;
  resolveSessionAttachment: Parameters<typeof projectRawIngressSessionAttachmentsV1>[0]['resolveSessionAttachment'];
  signal: AbortSignal;
}>;
type BytesInput<TFile> = MaterializeContext & Readonly<{
  attachments: readonly AttachmentPayloadV1<TFile>[];
  readFile: (file: TFile) => Promise<Uint8Array>;
  rpc: RpcHandlerInvoker;
}>;
type ScheduledInput = MaterializeContext & Readonly<{
  text?: string;
  meta?: Record<string, unknown>;
  stages: Pick<ComposerMediaStageStore, 'readAttachment'>;
  claimant: OrdinaryAttachmentClaimantV1;
  stagedAttachments: ComposerStagedAttachmentsV1;
  rpc: Pick<ReturnType<typeof registerTransferUploadRpcHandlers>, 'prepareSessionAttachment'>;
}>;
type Projection = ReturnType<typeof projectRawIngressSessionAttachmentsV1>;
type ScheduledResult =
  | Readonly<{ success: true; value: Projection }>
  | Readonly<{ success: false; code: 'scheduled_attachment_unavailable'; name: string }>;

function projectMaterializedAttachments(
  input: MaterializeContext,
  selected: readonly SessionAttachmentHandleV1[],
  text = '',
  meta: Record<string, unknown> = {},
): Projection {
  const structured = meta.happierStructuredInputV1;
  return projectIssuedAttachments({ sessionId: input.sessionId, text,
    meta: { ...meta, happierStructuredInputV1: {
      ...(structured && typeof structured === 'object' && !Array.isArray(structured) ? structured : {}),
      v: 1, sessionAttachments: selected,
    } },
    resolveSessionAttachment: input.resolveSessionAttachment });
}

async function materializeScheduledAttachments(input: ScheduledInput): Promise<ScheduledResult> {
  const unavailable = (name: string) => ({ success: false as const, code: 'scheduled_attachment_unavailable' as const, name });
  const attachments: AttachmentPayloadV1<ScheduledAttachmentFile>[] = [];
  for (const handle of input.stagedAttachments) {
    input.signal.throwIfAborted();
    const staged = await input.stages.readAttachment({ handle, claimant: input.claimant });
    if (staged.status !== 'ready') return unavailable(staged.name);
    attachments.push(staged.attachment);
  }
  const prepare = (file: ScheduledAttachmentFile | null, fields: Readonly<{
    fileName: string; relativePath: string; attachmentId?: string; directoryEntries?: string[];
  }>) => input.rpc.prepareSessionAttachment({ t: 'session_attachment_upload_v1',
    sessionId: input.sessionId, messageLocalId: input.messageLocalId, sizeBytes: file?.sizeBytes ?? 0, ...fields }, file, input.signal);
  const selected: SessionAttachmentHandleV1[] = [];
  for (const attachment of attachments) {
    const name = sanitizeAttachmentFileName(attachment.name);
    const root = `${attachment.id}/${name}`;
    let failedName = attachment.name;
    try {
      if (attachment.kind === 'file') {
        selected.push(await prepare(attachment.file, { fileName: name, relativePath: root, attachmentId: attachment.id }));
        continue;
      }
      for (const entry of attachment.entries) {
        failedName = entry.relativePath.split('/').at(-1)!;
        await prepare(entry.file, { fileName: failedName, relativePath: `${root}/${entry.relativePath}` });
      }
      failedName = attachment.name;
      selected.push(await prepare(null, { fileName: name, relativePath: root, attachmentId: attachment.id,
        directoryEntries: [...attachment.directories] }));
    } catch {
      input.signal.throwIfAborted();
      return unavailable(failedName);
    }
  }
  return { success: true, value: projectMaterializedAttachments(input, selected, input.text, input.meta) };
}

/** Materialize external or staged content through the target Session's upload/issuance owner. */
export function materializeSessionAttachments(input: ScheduledInput): Promise<ScheduledResult>;
export function materializeSessionAttachments<TFile>(input: BytesInput<TFile>): Promise<Projection>;
export async function materializeSessionAttachments<TFile>(input: BytesInput<TFile> | ScheduledInput): Promise<Projection | ScheduledResult> {
  if ('stages' in input) return materializeScheduledAttachments(input);
  const unavailable = () => new Error('session_attachment_materialization_unavailable');
  const relativePath = (value: string) => {
    const path = normalizeAttachmentRelativePathV1(value);
    if (!path) throw unavailable();
    return path;
  };
  const upload = async (bytes: Uint8Array, fields: Readonly<{
    fileName: string; attachmentId?: string; relativePath?: string; directoryEntries?: readonly string[];
  }>): Promise<SessionAttachmentHandleV1> => {
    input.signal.throwIfAborted();
    const result = await uploadBytesViaLocalRpc({ rpc: input.rpc, bytes,
      initRequest: { t: 'session_attachment_upload_v1', sessionId: input.sessionId,
        messageLocalId: input.messageLocalId, sizeBytes: bytes.byteLength, ...fields }, signal: input.signal });
    input.signal.throwIfAborted();
    if (!result.success || !result.response || typeof result.response !== 'object'
      || !('attachmentHandle' in result.response)) throw unavailable();
    const handle = SessionAttachmentHandleV1Schema.safeParse(result.response.attachmentHandle);
    if (!handle.success || handle.data.sessionId !== input.sessionId) throw unavailable();
    const issued = input.resolveSessionAttachment(handle.data);
    if (!issued || (fields.directoryEntries === undefined && (issued.sizeBytes !== bytes.byteLength
      || issued.sha256 !== createHash('sha256').update(bytes).digest('hex')))) throw unavailable();
    return handle.data;
  };
  const selected = await Promise.all(input.attachments.map(async (attachment) => {
    input.signal.throwIfAborted();
    if (attachment.kind === 'file') {
      return await upload(await input.readFile(attachment.file), { fileName: attachment.name, attachmentId: attachment.id });
    }
    // Like the incumbent file target's random filename prefix, each preparation
    // allocates a fresh root so a partial/previous attempt cannot block retry.
    const root = relativePath(`${randomUUID()}/${sanitizeAttachmentFileName(attachment.name)}`);
    const entries = attachment.entries.map(entry => ({ ...entry, relativePath: relativePath(entry.relativePath) }));
    const directories = attachment.directories.map(relativePath);
    await Promise.all(entries.map(async (entry) => {
      await upload(await input.readFile(entry.file), {
        fileName: entry.relativePath.split('/').at(-1)!, relativePath: `${root}/${entry.relativePath}`,
      });
    }));
    return await upload(new Uint8Array(), { fileName: attachment.name, attachmentId: attachment.id,
      relativePath: root, directoryEntries: directories });
  }));
  return projectMaterializedAttachments(input, selected);
}
