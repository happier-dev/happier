import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import type { DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { hostedApiDeploymentTargets, type HostedApiDeploymentTargetKey } from './hostedApiDeploymentTargets';

export function prepareHostedDeploymentTargetRead(
    key: HostedApiDeploymentTargetKey,
    secretValue: string,
    operation: Readonly<{ kind: 'inspect'; input: unknown } | { kind: 'options'; input: DeploymentTargetHostedOptionsInputV1 }>,
    signal: AbortSignal,
    fetchProvider: typeof fetch = globalThis.fetch,
    observeUnknownOutcome?: () => void,
): () => Promise<unknown> {
    const target = hostedApiDeploymentTargets[key];
    const http = createHostedDeploymentHttp(target, secretValue, fetchProvider, observeUnknownOutcome);
    return async () => {
        signal.throwIfAborted();
        const { run, readOptions } = await target.load();
        const io = { http, signal, now: Date.now };
        return operation.kind === 'options' ? readOptions(operation.input, io) : run('inspect', operation.input, io);
    };
}

export function createHostedDeploymentHttp(target: typeof hostedApiDeploymentTargets[HostedApiDeploymentTargetKey],
    secretValue: string, fetchProvider: typeof fetch, observeUnknownOutcome?: () => void,
): Pick<HttpService, 'request'> {
    const transport = createFetchPluginHttpRuntime(fetchProvider);
    let outcomeUnknown = false;
    let previousRead: Promise<unknown> = Promise.resolve();
    return {
        async request({ credentialBinding, ...request }, options) {
            if (credentialBinding?.kind !== 'connectedAccountPurpose' || credentialBinding.purpose !== target.purpose
                || credentialBinding.origin !== target.origin || credentialBinding.method !== request.method
                || credentialBinding.headerNames.length !== 1 || credentialBinding.headerNames[0] !== 'authorization'
                || new URL(request.url).origin !== target.origin || request.redirect !== 'error') {
                throw new PluginError({ code: 'deployment_access_denied', retryable: false });
            }
            const headers = { ...request.headers, authorization: `Bearer ${secretValue}` };
            if (!observeUnknownOutcome) return await transport.request({ ...request, headers }, options);
            if (request.method !== 'GET') throw new PluginError({ code: 'deployment_access_denied', retryable: false });
            // Vercel can request independent reads in parallel. In the broker, a lost response
            // stops subsequent provider I/O, so this inspection waits for each response body.
            const read = previousRead.then(async () => {
                if (outcomeUnknown) throw new PluginError({ code: 'outcome_unknown' });
                options?.signal?.throwIfAborted();
                try {
                    return await transport.request({ ...request, headers }, options);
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
