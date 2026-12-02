import type { HandoffExportRequestV1 } from '@happier-dev/agents';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { loadAdmittedPluginProcessRegistrations } from '@/plugins/runtime/lifecycle/activation/admittedProcessPlugins';
import type { AdmittedBackgroundServicePlugin } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessSource';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { logger } from '@/ui/logger';
import type { SessionHandoffAgentBundle } from '../types';
import { projectSessionHandoffExportFailure } from './exportFailure';
import { SESSION_HANDOFF_BUNDLE_CHUNK_BYTES, writeSessionHandoffAgentBundleArtifactContents } from './file';

export type MemberSessionExportEffect = Readonly<{
  kind: 'session_export';
  workspaceRoot: string;
  memberHome: string;
  agentId: string;
  plugins: readonly AdmittedBackgroundServicePlugin[];
  generation: number;
  request: Omit<HandoffExportRequestV1, 'directory'>;
}>;

export type MemberSessionExportRecord = Readonly<{ ok: true; sizeBytes: number }> | ActionExecuteFailure;
export type WriteMemberSessionExportBundleChunk = (offsetBytes: number, bytes: Uint8Array) => Promise<void>;

/** Resolve and package native state under the admitted member UID. The pipe conveys bytes, never a source path. */
export async function executeMemberSessionExport(
  effect: MemberSessionExportEffect,
  signal: AbortSignal,
  writeBundleChunk: WriteMemberSessionExportBundleChunk,
): Promise<MemberSessionExportRecord> {
  try {
    const registry = await loadAdmittedPluginProcessRegistrations(effect.plugins, effect.generation,
      async () => createUnavailablePluginServices());
    try {
      const lease = registry.agentRuntimesByAgentId.get(effect.agentId);
      const runtime = lease?.hasPrimaryRuntime ? await lease.createRuntime({ signal }) : undefined;
      const handoff = runtime?.surfaces?.handoff;
      if (!lease || !handoff) return projectSessionHandoffExportFailure({ ok: false, code: 'agent_version_unsupported' }, true);
      const context = await lease.createAgentRuntimeSurfaceInvocationContext({ cwd: effect.memberHome });
      const result = await handoff.exportBundle({ ...effect.request, directory: effect.memberHome }, { ...context, signal });
      if (!result.ok) return projectSessionHandoffExportFailure(result, true);

      let sizeBytes = 0;
      await writeSessionHandoffAgentBundleArtifactContents({
        agentBundle: result.value.bundle as SessionHandoffAgentBundle,
        sourceRoot: effect.memberHome,
        signal,
        write: async bytes => {
          for (let start = 0; start < bytes.byteLength; start += SESSION_HANDOFF_BUNDLE_CHUNK_BYTES) {
            signal.throwIfAborted();
            const chunk = bytes.subarray(start, start + SESSION_HANDOFF_BUNDLE_CHUNK_BYTES);
            await writeBundleChunk(sizeBytes, chunk);
            sizeBytes += chunk.byteLength;
          }
        },
      });
      return { ok: true, sizeBytes };
    } finally {
      await registry.dispose().catch(() => logger.warnLocalFile('[Session handoff] Member export registry cleanup failed'));
    }
  } catch {
    signal.throwIfAborted();
    return projectSessionHandoffExportFailure({ ok: false, code: 'handoff_failed' }, true);
  }
}
