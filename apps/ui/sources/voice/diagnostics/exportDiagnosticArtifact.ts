import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { createVoiceDiagnosticArtifactExportTarget, type VoiceDiagnosticArtifactExportTarget } from './artifactExportTarget';
import type { VoiceDiagnosticsClient } from './client';

/** Settings and Actions share the exact-machine download and the OS save/share boundary. */
export async function exportVoiceDiagnosticArtifact(input: Readonly<{
  client: VoiceDiagnosticsClient;
  artifactId: string;
  signal?: AbortSignal;
  isCurrent?: () => boolean | Promise<boolean>;
}>): Promise<'completed' | 'cancelled' | 'not_found'> {
  throwIfAborted(input.signal);
  if (await input.isCurrent?.() === false) return 'cancelled';
  let target: VoiceDiagnosticArtifactExportTarget | undefined;
  try {
    const result = await input.client.downloadArtifact({
      artifactId: input.artifactId,
      signal: input.signal,
      onInit: async metadata => {
        throwIfAborted(input.signal);
        const opened = await createVoiceDiagnosticArtifactExportTarget(metadata);
        if (!opened.ok) throw new Error(opened.error);
        target = opened.target;
      },
      destination: {
        // The transfer opens the sink with the admitted metadata before writing.
        writeBytes: async bytes => target!.destination.writeBytes(bytes),
        close: async () => target!.destination.close(),
        cleanup: async () => {}, // The export owns target cleanup through the save/share handoff.
      },
    });
    throwIfAborted(input.signal);
    if (await input.isCurrent?.() === false) return 'cancelled';
    if (!result.ok) {
      if (!target && result.errorCode === 'transfer_not_found') return 'not_found';
      throw new Error(result.error);
    }
    return await target!.complete(result.name);
  } finally {
    await target?.cleanup().catch(() => console.info('Voice diagnostic export cleanup failed'));
  }
}
