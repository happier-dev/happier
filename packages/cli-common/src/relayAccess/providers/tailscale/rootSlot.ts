import { classifyTailscaleServeRootSlot, runTailscaleFunnelDisable, runTailscaleServeDisable,
    runTailscaleServeStatus, tailscaleServeHttpsUrlForOwnedConfigFromStatus } from '../../../tailscale/index.js';
import type { RelayAccessExecutionContext, RelayAccessProviderStatusOptions } from '../../types.js';
import { resolveTailscaleRelayAccessCommandParams, resolveTailscaleRelayAccessDeadline } from './commandParams.js';

export async function readTailscaleRelayRootSlot(
    upstream: string,
    params: Parameters<typeof runTailscaleServeStatus>[0],
    deps: Parameters<typeof runTailscaleServeStatus>[1],
    httpsPort?: number,
) {
    return classifyTailscaleServeRootSlot(await runTailscaleServeStatus(params, deps), upstream, { httpsPort });
}

/** Turns off only what still leads to the saved upstream; a service that replaced it stays. */
export async function disableTailscaleRelayRoot(
    kind: 'serve' | 'funnel',
    context: RelayAccessExecutionContext,
    options: RelayAccessProviderStatusOptions,
) {
    const deadline = resolveTailscaleRelayAccessDeadline(options);
    const params = resolveTailscaleRelayAccessCommandParams(context, { ...options, deadline });
    const deps = { runCommand: context.runCommand, resolveCommandOnPath: context.resolveCommandOnPath };
    // Without the saved address nothing tells what Happier opened from another service.
    const { upstream, httpsPort, path } = context.route ?? { upstream: context.upstreamUrl ?? '', httpsPort: 443, path: '/' };
    const disable = kind === 'serve' ? runTailscaleServeDisable : runTailscaleFunnelDisable;
    if (path !== '/') {
        const serveStatusText = await runTailscaleServeStatus(params, deps);
        if (tailscaleServeHttpsUrlForOwnedConfigFromStatus({ serveStatusText, internalServerUrl: upstream, servePath: path, httpsPort })) {
            await disable({ ...params, httpsPort, servePath: path }, deps);
        }
        return;
    }
    const root = await readTailscaleRelayRootSlot(upstream, params, deps, httpsPort);
    if (root.kind === 'free') return;
    if (root.kind === 'conflict') {
        const address = root.httpsUrl ?? 'this Tailscale address';
        throw Object.assign(new Error(context.route
            ? `Another service uses ${address} now, so nothing was turned off. To forget the old setting, delete relay/access/local.json in the Happier folder of that computer. To close the address all the same, run "tailscale ${kind} --https=${httpsPort} --set-path=${path} off" there.`
            : `It was not saved what Happier opened at ${address}, so nothing was turned off. Set up the same access method again with "happier relay access configure", then turn it off. If another service uses the address, delete relay/access/local.json in the Happier folder of that computer instead.`),
        { code: 'tailscale_root_slot_conflict' });
    }
    await disable({ ...params, httpsPort, servePath: path }, deps);
}
