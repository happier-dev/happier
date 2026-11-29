import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';

export type AttachedRunRuntimeContext = Readonly<{
  resolvedMetadata: Metadata;
  runtimeDirectory: string;
  sessionMetadataSnapshot: Metadata | null;
}>;

export function resolveAttachedRunRuntimeContext(params: Readonly<{
  session: Pick<ApiSessionClient, 'getMetadataSnapshot'>;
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
    // Deferred startup can omit the workspace from both metadata views.
    // Fall back to the launch's admitted working directory.
    : resolvedMetadata.path || params.metadata.path || undefined;

  return {
    resolvedMetadata,
    runtimeDirectory: resolvedRuntimeDirectory ?? params.fallbackDirectory ?? '',
    sessionMetadataSnapshot,
  };
}
