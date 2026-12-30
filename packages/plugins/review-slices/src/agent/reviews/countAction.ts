import { isAbsolute } from 'node:path';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { resolveClawpatchReviewSelection, type ClawpatchReviewOptions } from './execution.js';
import { countClawpatchSlices } from './run.js';

export const CLAWPATCH_COUNT_ACTION = 'count';

export async function countClawpatchReview(input: unknown, context: PluginInvocationContext) {
  // The host validates this input with the same options schema as the Hunt profile.
  const { cwd, options, reviewer } = input as Readonly<{ cwd: string; options: ClawpatchReviewOptions;
    reviewer?: Readonly<{ agentId?: string; modelId?: string }> }>;
  if (!isAbsolute(cwd)) throw new PluginError({
    code: 'clawpatch_scope_unsupported', message: 'clawpatch requires an admitted repository scope.',
  });
  const count = await countClawpatchSlices({
    ...resolveClawpatchReviewSelection(cwd, options, context.requesterAccount?.accountId, reviewer),
    exec: context.services.exec, fs: context.services.fs, signal: context.signal,
    onCleanupFailure: () => context.services.logger.warn('clawpatch Count cleanup failed.'),
  });
  return { count, unit: 'slices' as const };
}
