import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';

import { CodeRabbitReviewBackend } from './CodeRabbitReviewBackend.js';

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  const mergedEnv = opts.isolation?.env || opts.isolation?.unsetEnv?.length
    ? buildEffectiveProcessEnv(process.env, opts.isolation?.env, opts.isolation?.unsetEnv)
    : undefined;
  return new CodeRabbitReviewBackend({ cwd: opts.cwd, env: mergedEnv, start: opts.start ?? undefined });
};
