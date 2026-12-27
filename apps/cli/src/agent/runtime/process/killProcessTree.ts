import psList from 'ps-list';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';

import {
  killProcessTree as terminateProcessTree,
  type ProcessTreeOptions as ProcessTreeOwnerOptions,
  type ProcessTreeRoot,
  type ProcessTreeTerminationResult,
} from '../../../../scripts/process_tree.cjs';
import { logger } from '@/ui/logger';

type ProcessTreeOptions = Omit<ProcessTreeOwnerOptions, 'readProcessInstanceFingerprint'>;

export function isProcessTreeTerminationIncomplete(error: unknown): error is Error & { code: 'process_tree_termination_incomplete' } {
  return error instanceof Error && 'code' in error && error.code === 'process_tree_termination_incomplete';
}

// The launcher requires this same CJS owner as a sidecar. Static imports bundle it
// into the compiled CLI, including detached installer promotion runners.

export async function killProcessTree(proc: ProcessTreeRoot, opts?: ProcessTreeOptions): Promise<ProcessTreeTerminationResult> {
  try {
    return await terminateProcessTree(proc, {
      ...opts,
      readProcessInstanceFingerprint: readProcessInstanceFingerprintSync,
    }, psList);
  } catch (error) {
    // Existing best-effort callers may catch cleanup rejection. Keep this outcome
    // observable at its canonical owner without exposing OS errors or terminal noise.
    if (isProcessTreeTerminationIncomplete(error)) {
      logger.infoFile('[process-tree] Owned process cleanup could not be verified', {
        code: 'process_tree_termination_incomplete',
        discoveryFailed: 'discoveryFailed' in error && error.discoveryFailed === true,
        discoveryErrorCode: 'discoveryErrorCode' in error ? error.discoveryErrorCode : undefined,
        probeFailed: 'probeFailed' in error && error.probeFailed === true,
        signallingFailed: 'signallingFailed' in error && error.signallingFailed === true,
      });
    }
    throw error;
  }
}
