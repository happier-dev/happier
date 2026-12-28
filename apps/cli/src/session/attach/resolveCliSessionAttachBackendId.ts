import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';

export function resolveCliSessionAttachBackendId(metadata: Record<string, unknown> | null): string | null {
  return resolveBackendTargetFromSessionMetadata(metadata)?.backendId ?? null;
}
