import type { HandoffExportRequestV1 } from '@happier-dev/agents';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { publishSessionHandoffAgentBundleArtifact, SESSION_HANDOFF_BUNDLE_CHUNK_BYTES } from './file';
import { memberHandoffUnavailable, type prepareSessionHandoffMemberRuntime } from './memberRuntime';
import type { MemberSessionExportEffect, MemberSessionExportRecord, WriteMemberSessionExportBundleChunk } from './memberExportEffect';

/** The destination path belongs to the source export store. The member gets only an offset-addressed byte sink. */
export async function writeMemberSessionHandoffArtifact(input: Readonly<{
  member: NonNullable<Awaited<ReturnType<typeof prepareSessionHandoffMemberRuntime>>>;
  agentId: string;
  materializationKey: string;
  request: Omit<HandoffExportRequestV1, 'directory'>;
  filePath: string;
  signal: AbortSignal;
  onProgress?: (progress: Readonly<{ currentBytes: number; totalBytes: number }>) => void;
}>): Promise<Readonly<{ sizeBytes: number; manifestHash: string }>> {
  return await publishSessionHandoffAgentBundleArtifact(input.filePath, async file => {
    let offset = 0;
    let record: MemberSessionExportRecord | undefined;
    let failure: unknown;
    const writeBundleChunk: WriteMemberSessionExportBundleChunk = async (position, bytes) => {
      input.signal.throwIfAborted();
      if (position !== offset || !(bytes instanceof Uint8Array)
        || !bytes.byteLength || bytes.byteLength > SESSION_HANDOFF_BUNDLE_CHUNK_BYTES
        || !Number.isSafeInteger(offset + bytes.byteLength)) {
        throw new Error('Invalid session handoff transfer payload');
      }
      await file.writeFile(bytes);
      offset += bytes.byteLength;
    };
    const outcome = await input.member.run(input.agentId, input.signal, ({ workspaceRoot, memberHome, plugins, generation }) => {
      const effect: MemberSessionExportEffect = { workspaceRoot, memberHome, plugins, generation,
        kind: 'session_export', agentId: input.agentId, request: input.request };
      return { effect, services: {
        onEffectsIssued: async () => {},
        complete: async () => { throw memberHandoffUnavailable(); },
        fail: async (error: Error) => { failure = error; },
        completeSessionExport: async (value: MemberSessionExportRecord) => { record = value; },
        writeSessionExportBundleChunk: writeBundleChunk,
      } };
    }, input.materializationKey);
    if (outcome.failure !== undefined) throw outcome.failure;
    if (failure) throw failure;
    input.signal.throwIfAborted();
    if (!outcome.settled || !record) {
      throw Object.assign(new Error('The member export outcome is unknown'), { code: 'workspace_effect_outcome_unknown' });
    }
    if (!record.ok) throw createActionExecuteFailureError(record);
    if (record.sizeBytes <= 0 || record.sizeBytes !== offset) throw new Error('Invalid session handoff transfer payload');
    input.onProgress?.({ currentBytes: offset, totalBytes: offset });
  }, input.signal);
}
