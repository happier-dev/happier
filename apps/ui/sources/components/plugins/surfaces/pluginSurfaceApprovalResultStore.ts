import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { waitForDeferredActionResult } from '@/components/approvals/observeActionApprovalContinuation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** A mounted plugin can read the settlement of its own exact approval, including after a remount. */
export function createPluginSurfaceApprovalResultStore(accountLifetime: ServerAccountScopeLifetime, pluginId: string) {
    return createPluginUiResourceStore({ accountLifetime, client: {
        async readResource(reference, options) {
            if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result') {
                throw new PluginError({ code: 'plugin_resource_request_invalid' });
            }
            const { artifactId, actionId } = reference.input;
            let settled = false;
            const missing = new AbortController();
            const result = await waitForDeferredActionResult({
                result: { ok: true, result: { kind: 'approval_request_created', artifactId, actionId } },
                actionId,
                pluginId,
                lifetime: accountLifetime,
                signal: options?.signal ? AbortSignal.any([options.signal, missing.signal]) : missing.signal,
                onMissing: () => missing.abort(),
                onObservedSettlement: () => { settled = true; },
                fetchArtifact: async (id, signal) => {
                    const { scope } = accountLifetime;
                    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                    try {
                        return await account.fetchArtifact(id, { signal, fresh: true });
                    } finally {
                        account.dispose();
                    }
                },
            });
            const observation = missing.signal.aborted
                ? { settled: true, result: { ok: false, errorCode: 'approval_not_found', error: 'approval_not_found' } }
                : { settled, result };
            const bytes = new TextEncoder().encode(JSON.stringify(projectNativeJsonValueForTransport(observation)));
            return { contentType: 'application/json', bytes, digest: computePluginUiArtifactSha256DigestV1(bytes) };
        },
    } });
}
