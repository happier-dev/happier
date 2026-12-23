import { describe, expect, it, vi } from 'vitest';

import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { observePrivateBrokerDeploymentEffect } from './privateBrokerVercel';

const baseEffect = {
    homeId: `srv_${'a'.repeat(32)}`,
    accountId: 'account-a',
    repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' } as const,
    providerAccountId: 'team_exact',
    providerProjectId: 'prj_exact',
    providerEnvironment: { kind: 'native', selection: { kind: 'production' } } as const,
    resourceId: 'broker:vercel',
    resourceRevision: 1,
    sourceRevision: 1,
    projectSourceId: 'source-1',
    environmentId: 'env-1',
    targetLinkId: 'link-1',
    expectedTargetLinkRevision: 1,
    operationId: 'op-1',
    operation: 'vercel.deploy' as const,
};

describe('privateBrokerVercel failure projection', () => {
    it('forwards retryable and non-429 PluginError details in an ActionExecuteFailure envelope', async () => {
        const result = await observePrivateBrokerDeploymentEffect(baseEffect, 'dpl_1', {
            http: {
                request: vi.fn(async () => {
                    throw new PluginError({
                        code: 'deployment_unavailable',
                        message: 'Upstream temporarily overloaded',
                        retryable: true,
                        details: { reason: 'upstream_overloaded' },
                    });
                }),
            },
            signal: new AbortController().signal,
            now: () => 1_700_000_000_000,
        });

        expect(result.ok).toBe(false);
        const parsed = ActionExecuteFailureSchema.parse(result);
        expect(parsed).toMatchObject({
            ok: false,
            errorCode: 'deployment_unavailable',
            details: {
                reason: 'upstream_overloaded',
                retryable: true,
            },
        });
    });

    it('preserves 429 rate-limit details alongside retryable in an ActionExecuteFailure envelope', async () => {
        const resetAtMs = 1_700_000_060_000;
        const result = await observePrivateBrokerDeploymentEffect(baseEffect, 'dpl_2', {
            http: {
                request: vi.fn(async () => {
                    throw new PluginError({
                        code: 'provider_request_failed',
                        message: 'Rate limited',
                        retryable: true,
                        details: { resetAtMs },
                        failureCause: {
                            phase: 'deployment.vercel.observe',
                            errorClass: 'Error',
                            errorCode: 'provider_request_failed',
                            httpStatus: 429,
                        },
                    });
                }),
            },
            signal: new AbortController().signal,
            now: () => 1_700_000_000_000,
        });

        expect(result.ok).toBe(false);
        const parsed = ActionExecuteFailureSchema.parse(result);
        expect(parsed).toMatchObject({
            ok: false,
            errorCode: 'provider_request_failed',
            failureCause: { httpStatus: 429 },
            details: {
                resetAtMs,
                retryable: true,
            },
        });
    });
});
