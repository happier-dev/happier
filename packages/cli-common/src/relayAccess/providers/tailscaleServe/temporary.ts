import { isIPv4 } from 'node:net';

import { isLocalRelayPortBindable } from '../../../firstPartyRuntime/resolveNonCollidingRelayPort.js';
import {
    classifyTailscaleServeRootSlot, extractTailscaleServeApprovalUrl,
    resolveTailscaleBin, runTailscaleServeStatus, runTailscaleStatusJson, sanitizeTailscaleEnv,
} from '../../../tailscale/index.js';
import { readTailscaleForegroundServeRootUrl } from '../../../tailscale/serveStatus.js';
import { relayAccessProviderDescriptorsById } from '../../catalog.js';
import { createRelayAccessDiagnostic } from '../../diagnostics.js';
import type { PrepareTemporaryRelayAccess, TemporaryRelayAccessConnector } from '../../temporary.js';
import { resolveTailscaleRelayAccessCommandParams, resolveTailscaleRelayAccessDeadline } from '../tailscale/commandParams.js';

/**
 * One HTTPS port of the tailnet name serves one app, and the Home usually holds 443. Below the system's
 * ephemeral range and away from the ports Funnel can publish (443, 8443, 10000).
 */
const TAILNET_HTTPS_PORTS = [443, ...Array.from({ length: 20 }, (_, index) => 24_430 + index)];
/** Tailscale's own words for a port that is taken, from its CLI (1.90) and its daemon (1.104). */
const PORT_TAKEN = /\b(?:listener already exists for port \d+|foreground already exists under this port|background configuration already exists|port (?:\d+ )?is already serving)\b/u;

/** `serve status` leaves out foreground entries, so a port that looks free can still be refused at start. */
async function* freeHttpsPorts(status: string, upstreamUrl: string, candidates: readonly number[]) {
    for (const httpsPort of candidates) {
        if (classifyTailscaleServeRootSlot(status, upstreamUrl, { httpsPort, requireVacantListener: true }).kind !== 'free') continue;
        // Serving on a port a program listens on would hide that program from the tailnet.
        if (httpsPort === 443 || await isLocalRelayPortBindable({ host: '0.0.0.0', port: httpsPort })) yield httpsPort;
    }
}

export const prepareTemporaryTailscaleServe: PrepareTemporaryRelayAccess = async ({ ctx, origin, address, ...options }) => {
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
        const savedUrl = address === undefined ? undefined : new URL(address);
        // Exact existing routes also have an owner. This temporary session
        // may only acquire a vacant port and stops through its own process.
        const ports = freeHttpsPorts(await runTailscaleServeStatus(params, deps), upstreamUrl,
            savedUrl === undefined ? TAILNET_HTTPS_PORTS : [Number(savedUrl.port || 443)]);
        const first = await ports.next();
        if (first.done) return { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' };
        phase = 'tailscale.status';
        const backend = await runTailscaleStatusJson(params, deps);
        if (!backend.running) return { kind: 'unavailable', reason: backend.daemonReachable && !backend.loggedIn
            ? 'provider_not_authenticated' : 'tailscale_not_running' };
        if (savedUrl && savedUrl.hostname !== backend.dnsName) return { kind: 'unavailable', reason: 'connector_start_failed' };
        if (!origin) return { kind: 'available', connector: null };
        const readApproval = (line: string) => {
            const approvalUrl = extractTailscaleServeApprovalUrl(line);
            return approvalUrl ? { kind: 'unavailable', reason: 'tailscale_serve_approval_required', approvalUrl } as const : undefined;
        };
        const connect = (httpsPort: number): TemporaryRelayAccessConnector => {
            let urlLine = '';
            return {
                command,
                // No --bg. The native IPN watch owns this mount's lifetime.
                args: ['serve', ...(httpsPort === 443 ? [] : [`--https=${httpsPort}`]), upstreamUrl],
                env: sanitizeTailscaleEnv(ctx.env),
                stdout: line => {
                    const approval = readApproval(line);
                    if (approval) return approval;
                    if (line.trimStart().startsWith('https://')) urlLine = line;
                    const url = urlLine && readTailscaleForegroundServeRootUrl(urlLine, line, upstreamUrl, httpsPort);
                    return url ? { kind: 'ready', url } : undefined;
                },
                stderr: line => PORT_TAKEN.test(line)
                    ? { kind: 'unavailable', reason: 'tailscale_root_slot_conflict' } : readApproval(line),
                elsewhere: async () => {
                    const next = await ports.next();
                    return next.done ? null : connect(next.value);
                },
            };
        };
        return { kind: 'available', connector: connect(first.value) };
    } catch (error) {
        const diagnostic = createRelayAccessDiagnostic({ providerId: relayAccessProviderDescriptorsById.tailscaleServe.id, phase, error });
        return { kind: 'unavailable', reason: diagnostic.code, diagnostic };
    }
};
