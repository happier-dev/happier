import { isIPv4 } from 'node:net';

import {
    extractTailscaleServeApprovalUrl,
    resolveTailscaleBin, runTailscaleStatusJson, sanitizeTailscaleEnv,
} from '../../../tailscale/index.js';
import { readTailscaleForegroundServeRootUrl } from '../../../tailscale/serveStatus.js';
import { relayAccessProviderDescriptorsById } from '../../catalog.js';
import { createRelayAccessDiagnostic } from '../../diagnostics.js';
import type { PrepareTemporaryRelayAccess } from '../../temporary.js';
import { resolveTailscaleRelayAccessCommandParams, resolveTailscaleRelayAccessDeadline } from '../tailscale/commandParams.js';
import { readTailscaleRelayRootSlot } from '../tailscale/rootSlot.js';

export const prepareTemporaryTailscaleServe: PrepareTemporaryRelayAccess = async ({ ctx, origin, ...options }) => {
    // Loopback, or a container's own address when it publishes no port (seen with Tailscale 1.104).
    // Keep the transport explicit instead of silently translating a service bound to IPv6.
    if (origin && !isIPv4(origin.hostname)) return { kind: 'unavailable', reason: 'invalid_origin' };
    const deps = { runCommand: ctx.runCommand, resolveCommandOnPath: ctx.resolveCommandOnPath };
    const upstreamUrl = origin?.toString() ?? '';
    let phase = 'tailscale.serve.status';
    try {
        const command = await resolveTailscaleBin({ env: ctx.env }, deps);
        const deadline = resolveTailscaleRelayAccessDeadline(options);
        const params = { ...resolveTailscaleRelayAccessCommandParams({ ...ctx, upstreamUrl }, { ...options, deadline }), tailscaleBin: command };
        const slot = await readTailscaleRelayRootSlot(upstreamUrl, params, deps, undefined, true);
        // Exact existing routes also have an owner. This temporary session
        // may only acquire a vacant slot and stops through its own process.
        if (slot.kind !== 'free') return { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' };
        phase = 'tailscale.status';
        const backend = await runTailscaleStatusJson(params, deps);
        if (!backend.running) return { kind: 'unavailable', reason: backend.daemonReachable && !backend.loggedIn
            ? 'provider_not_authenticated' : 'tailscale_not_running' };
        if (!origin) return { kind: 'available', connector: null };
        let urlLine = '';
        const readApproval = (line: string) => {
            const approvalUrl = extractTailscaleServeApprovalUrl(line);
            return approvalUrl ? { kind: 'unavailable', reason: 'tailscale_serve_approval_required', approvalUrl } as const : undefined;
        };
        return { kind: 'available', connector: {
            command,
            // No --bg. The native IPN watch owns this mount's lifetime.
            args: ['serve', upstreamUrl],
            env: sanitizeTailscaleEnv(ctx.env),
            stdout: line => {
                const approval = readApproval(line);
                if (approval) return approval;
                if (line.trimStart().startsWith('https://')) urlLine = line;
                const url = urlLine && readTailscaleForegroundServeRootUrl(urlLine, line, upstreamUrl);
                return url ? { kind: 'ready', url } : undefined;
            },
            stderr: line => /\blistener already exists for port 443\b/u.test(line)
                ? { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' } : readApproval(line),
        } };
    } catch (error) {
        const diagnostic = createRelayAccessDiagnostic({ providerId: relayAccessProviderDescriptorsById.tailscaleServe.id, phase, error });
        return { kind: 'unavailable', reason: diagnostic.code, diagnostic };
    }
};
