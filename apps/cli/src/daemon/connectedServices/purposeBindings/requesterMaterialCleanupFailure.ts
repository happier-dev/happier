import { logger } from '@/ui/logger';

/** Kept apart from the material owner, so reporting a failed cleanup doesn't load the whole credential runtime. */
export function reportRequesterMaterialCleanupFailure(requestId?: string): void {
  try { logger.warnLocalFile('Requester material cleanup failed', {
    code: 'requester_material_cleanup_failed', phase: 'requester_material_cleanup',
    ...(requestId ? { requestId } : {}),
  }); } catch { /* Private diagnostics never replace the primary typed failure. */ }
}
