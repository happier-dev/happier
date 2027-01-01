import { PROVIDER_REDACTION_REPLACEMENT, redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/http';
import { DeploymentLogsReadSuccessV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import type { DeploymentTargetRuntimeRoleInputSchemasV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { bindHostedDeploymentBearer, createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import type { DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { z } from 'zod';

import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { projectHostedDeploymentLifecycleOperands } from '@/app/deployments/hostedDeploymentOperationContract';

import { readPlatformDeploymentTarget, runPlatformTargetRole, type PlatformDeploymentTarget, type PlatformDeploymentTargetKey } from './platformTargetRole';

export function prepareHostedDeploymentTargetRead(
    key: PlatformDeploymentTargetKey,
    secretValue: string,
    operation: Readonly<{ kind: 'inspect'; input: unknown } | { kind: 'options'; input: DeploymentTargetHostedOptionsInputV1 }>,
    signal: AbortSignal,
    fetchProvider: OutboundIdentityFetch['fetch'] = globalThis.fetch,
    observeUnknownOutcome?: () => void,
): () => Promise<unknown> {
    const target = readPlatformDeploymentTarget(key);
    const http = createHostedDeploymentHttp(target, secretValue, fetchProvider, observeUnknownOutcome);
    const io = { http, signal, now: Date.now };
    return () => operation.kind === 'options' ? runPlatformTargetRole(key, 'options', operation.input, io)
        : runPlatformTargetRole(key, 'inspect', operation.input, io);
}

/** The worker, Check status and the private service invoke the same provider role with their admitted credential. */
export function runHostedDeploymentLifecycle(
    target: PlatformDeploymentTargetKey,
    operation: Parameters<typeof projectHostedDeploymentLifecycleOperands>[0],
    receipt: Parameters<typeof projectHostedDeploymentLifecycleOperands>[1],
    providerDeploymentId: string | undefined, role: 'observe' | 'cancel', secret: string, signal: AbortSignal,
    fetchProvider: OutboundIdentityFetch['fetch'] = globalThis.fetch,
) {
    const operands = projectHostedDeploymentLifecycleOperands(operation, receipt, providerDeploymentId);
    const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), secret, fetchProvider);
    return runPlatformTargetRole(target, role, operands, { http, signal, now: Date.now });
}

export async function runHostedDeploymentBuildLogs(
    target: PlatformDeploymentTargetKey,
    operands: Omit<z.input<(typeof DeploymentTargetRuntimeRoleInputSchemasV1)['logs.build']>, 'credentialRef'>,
    secret: string, signal: AbortSignal, fetchProvider: OutboundIdentityFetch['fetch'] = globalThis.fetch,
) {
    try {
        signal.throwIfAborted();
        const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), secret, fetchProvider);
        const logs = await runPlatformTargetRole(target, 'logs.build', operands, { http, signal, now: Date.now });
        const { environmentId, deploymentId, targetLinkId } = operands;
        return DeploymentLogsReadSuccessV1Schema.parse({ ok: true, kind: 'build', environmentId, deploymentId,
            targetLinkId, logs: redactPluginInvocationResultData(logs,
                text => text.replaceAll(secret, PROVIDER_REDACTION_REPLACEMENT)) });
    } catch (error) {
        const code = signal.aborted ? 'cancelled' : isPluginError(error) ? error.code : 'deployment_log_unavailable';
        return { ok: false as const, error: code, errorCode: code };
    }
}

function asksPublicAddress(input: Parameters<HttpService['request']>[0], hostSuffix: string | undefined): boolean {
    if (hostSuffix === undefined || input.credentialBinding !== undefined || input.method !== 'GET' || input.redirect !== 'manual') return false;
    const url = new URL(input.url);
    return url.protocol === 'https:' && url.host.endsWith(`.${hostSuffix}`);
}

export function createHostedDeploymentHttp(target: PlatformDeploymentTarget,
    secretValue: string, fetchProvider: OutboundIdentityFetch['fetch'], observeUnknownOutcome?: () => void,
): Pick<HttpService, 'request'> {
    const transport = createFetchPluginHttpRuntime(fetchProvider);
    let outcomeUnknown = false;
    let previousRead: Promise<unknown> = Promise.resolve();
    return {
        async request(input, options) {
            if (asksPublicAddress(input, target.publicHostSuffix)) return await transport.request(input, options);
            const request = bindHostedDeploymentBearer(input, target, secretValue);
            if (!observeUnknownOutcome) return await transport.request(request, options);
            if (request.method !== 'GET') throw new PluginError({ code: 'deployment_access_denied', retryable: false });
            // Vercel can request independent reads in parallel. In the broker, a lost response
            // stops subsequent provider I/O, so this inspection waits for each response body.
            const read = previousRead.then(async () => {
                if (outcomeUnknown) throw new PluginError({ code: 'outcome_unknown' });
                options?.signal?.throwIfAborted();
                try {
                    return await transport.request(request, options);
                } catch (error) {
                    // The fetch adapter types failed sends. Interrupted bodies surface as transport errors.
                    if (!isPluginError(error) || error.code === 'outcome_unknown') {
                        outcomeUnknown = true;
                        observeUnknownOutcome();
                    }
                    throw error;
                }
            });
            previousRead = read.catch(() => undefined);
            return await read;
        },
    };
}
