import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';

export type AttachedRunRuntimeContext = Readonly<{
  resolvedMetadata: Metadata;
  runtimeDirectory: string;
  sessionMetadataSnapshot: Metadata | null;
}>;

export function resolveAttachedRunRuntimeContext(params: Readonly<{
  session: Pick<ApiSessionClient, 'getMetadataSnapshot' | 'preparedWorkingDirectory'>;
  metadata: Metadata;
  resolveRuntimeDirectory?: (params: { session: ApiSessionClient; metadata: Metadata }) => string;
  fallbackDirectory?: string;
  preferStartupMetadata?: boolean;
}>): AttachedRunRuntimeContext {
  const sessionMetadataSnapshot = params.preferStartupMetadata
    ? params.metadata
    : params.session.getMetadataSnapshot() ?? null;
  const resolvedMetadata = sessionMetadataSnapshot ?? params.metadata;
  const resolvedRuntimeDirectory = params.resolveRuntimeDirectory
    ? params.resolveRuntimeDirectory({
      session: params.session as ApiSessionClient,
      metadata: resolvedMetadata,
    })
    // A replacement attach can still see the source workspace in Session metadata.
    : params.session.preparedWorkingDirectory ?? (resolvedMetadata.path || params.metadata.path || undefined);

  return {
    resolvedMetadata,
    runtimeDirectory: resolvedRuntimeDirectory ?? params.fallbackDirectory ?? '',
    sessionMetadataSnapshot,
  };
}
