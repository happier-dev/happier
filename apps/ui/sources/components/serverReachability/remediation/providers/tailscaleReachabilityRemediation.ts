import type {
    EndpointReachabilityRemediation,
    EndpointReachabilityRemediationDefinition,
    EndpointReachabilityRemediationParams,
} from '../types';

function normalizeHostname(rawUrl: string): string | null {
    const value = String(rawUrl ?? '').trim();
    if (!value) return null;
    try {
        return new URL(value).hostname.trim().toLowerCase() || null;
    } catch {
        return null;
    }
}

function isTailscaleHostname(hostname: string | null): boolean {
    if (!hostname) return false;
    return hostname.endsWith('.ts.net');
}

async function resolveTailscaleRemediation(
    params: EndpointReachabilityRemediationParams,
): Promise<EndpointReachabilityRemediation | null> {
    if (!params.isDesktopShell || params.readiness.status !== 'server_unreachable' || params.readiness.failure) {
        return null;
    }

    try {
        const [{ getDefaultSystemTaskRunner, waitForSystemTaskResult }, { SYSTEM_TASK_PROTOCOL_VERSION },
            { createTailscaleEnsureReadyTaskSpec }] = await Promise.all([
            import('@/components/systemTasks'),
            import('@happier-dev/protocol/system/tasks/spec'),
            import('@happier-dev/protocol/system/tasks/tailscaleEnsureReadyTaskContract'),
        ]);
        if (params.signal?.aborted) return null;
        const runner = getDefaultSystemTaskRunner();
        const taskId = await runner.start({
            ...createTailscaleEnsureReadyTaskSpec({ installPolicy: 'skip', loginPolicy: 'skip' }),
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        });
        const result = await waitForSystemTaskResult(runner, taskId, { signal: params.signal });
        // Only offer the action for a problem that the install/sign-in task can fix.
        if (result.ok || (result.error.code !== 'tailscale_not_installed' && result.error.code !== 'tailscale_login_required')) {
            return null;
        }
    } catch {
        // Without a local diagnosis, the caller retains the original Home failure.
        return null;
    }

    return {
        kind: 'tailscale_unreachable',
        provider: 'tailscale',
        titleKey: 'server.reachabilityRemediation.tailscale.title',
        bodyKey: 'server.reachabilityRemediation.tailscale.desktopBody',
        actions: [
            {
                id: 'prepare_tailscale',
                kind: 'callback',
                labelKey: 'server.reachabilityRemediation.tailscale.desktopPrepareAction',
                callbackSlot: 'tailscale.ensureReady',
            },
            {
                id: 'retry',
                kind: 'retry',
                labelKey: 'common.retry',
            },
        ],
    };
}

export const tailscaleReachabilityRemediationDefinition: EndpointReachabilityRemediationDefinition = {
    providerId: 'tailscale',
    matchesEndpoint: (endpointUrl) => isTailscaleHostname(normalizeHostname(endpointUrl)),
    resolveRemediation: resolveTailscaleRemediation,
};
