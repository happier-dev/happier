import {
    createRelayAccessDiagnostic,
} from '../../diagnostics.js';
import type { RelayAccessProvider, RelayAccessProviderExposure } from '../../types.js';
import {
    resolveTailscaleRelayAccessCommandParams,
    resolveTailscaleRelayAccessDeadline,
} from './commandParams.js';

import {
    readTailscaleFunnelConflict,
    readTailscaleServeAddress,
    runTailscaleFunnelEnable,
    runTailscaleFunnelStatus,
    runTailscaleServeEnable,
    runTailscaleServeStatus,
    runTailscaleStatusJson,
} from '../../../tailscale/index.js';
import { disableTailscaleRelayRoot, readTailscaleRelayRootSlot } from './rootSlot.js';

import { readBuiltinRelayAccessProviderId, relayAccessProviderDescriptorsById } from '../../catalog.js';

/** Private access was chosen, but the internet reaches the address. Happier did not open it, so the person closes it. */
function describeOpenFunnel(shareUrl: string) {
    const { port, pathname } = new URL(shareUrl);
    return {
        reason: 'tailscale_root_slot_conflict',
        code: 'tailscale_funnel_open',
        message: `${shareUrl} is open to the internet through Tailscale Funnel, so access is not private. On the computer that runs the Home, close it with "tailscale funnel --https=${port || '443'} --set-path=${pathname} off", then choose private access again.`,
        exposure: 'funnel',
        shareUrl,
    } as const;
}

export function createTailscaleRelayAccessProvider(exposure: RelayAccessProviderExposure): RelayAccessProvider {
    const privateExposure = exposure === 'private';
    const providerId = privateExposure ? 'tailscaleServe' : 'tailscaleFunnel';
    const descriptor = relayAccessProviderDescriptorsById[providerId];
    const command = privateExposure ? 'serve' : 'funnel';
    const enable = privateExposure ? runTailscaleServeEnable : runTailscaleFunnelEnable;
    const status = privateExposure ? runTailscaleServeStatus : runTailscaleFunnelStatus;
    return {
        descriptor,
        configure: async ({ config, ctx, timeoutMs, deadline, signal }) => {
            if (readBuiltinRelayAccessProviderId(config.provider) !== providerId) {
                return { state: 'unknown' };
            }

            const upstreamUrl = String(ctx.upstreamUrl ?? '').trim();
            if (!upstreamUrl) {
                return {
                    state: 'error',
                    details: {
                        reason: 'missing_upstream_url',
                    },
                };
            }

            // Until the native command starts, a failure has changed nothing.
            let effectAttempted = false;
            try {
                const commandDeadline = resolveTailscaleRelayAccessDeadline({ timeoutMs, deadline, signal });
                const commandParams = resolveTailscaleRelayAccessCommandParams(ctx, {
                    timeoutMs,
                    deadline: commandDeadline,
                    signal,
                });
                const deps = { runCommand: ctx.runCommand, resolveCommandOnPath: ctx.resolveCommandOnPath };
                let rootSlot;
                if (privateExposure) {
                    rootSlot = await readTailscaleRelayRootSlot(upstreamUrl, commandParams, deps, ctx.route?.httpsPort);
                } else {
                    const snapshot = await runTailscaleStatusJson(commandParams, deps);
                    if (!snapshot.daemonReachable || snapshot.backendState === 'Stopped') {
                        return { state: 'error', details: { reason: 'tailscale_not_running',
                            message: 'Start Tailscale and try again.', effectAttempted } };
                    }
                    // Funnel publishes this computer's own name, whatever name the person typed for the Home.
                    const serveConfig = await runTailscaleServeStatus({ ...commandParams, json: true }, deps);
                    rootSlot = readTailscaleFunnelConflict(serveConfig, upstreamUrl, {
                        hostname: snapshot.dnsName,
                        httpsPort: ctx.route?.httpsPort,
                    });
                }
                if (privateExposure && rootSlot?.kind === 'exact' && rootSlot.exposure === 'funnel' && rootSlot.httpsUrl) {
                    return { state: 'error', details: { ...describeOpenFunnel(rootSlot.httpsUrl), effectAttempted } };
                }
                if (rootSlot?.kind === 'conflict') {
                    return {
                        state: 'error',
                        details: {
                            reason: 'tailscale_root_slot_conflict',
                            message: 'Another service also uses this Tailscale address. Move it to another port, then try again.',
                            effectAttempted,
                            exposure: rootSlot.exposure,
                            shareUrl: rootSlot.httpsUrl,
                        },
                    };
                }
                if (rootSlot?.kind === 'exact') {
                    return rootSlot.httpsUrl
                        ? { state: 'enabled', shareUrl: rootSlot.httpsUrl }
                        : { state: 'unknown' };
                }
                effectAttempted = true;
                const res = await enable(
                    {
                        ...commandParams,
                        upstreamUrl,
                    },
                    deps,
                );

                if (res.approvalUrl) {
                    return {
                        state: 'needs_auth',
                        details: {
                            reason: `tailscale_${command}_approval_required`,
                            approvalUrl: res.approvalUrl,
                        },
                    };
                }

                if (res.httpsUrl) {
                    return {
                        state: 'enabled',
                        shareUrl: res.httpsUrl,
                    };
                }
            } catch (error) {
                return {
                    state: 'error',
                    details: { ...createRelayAccessDiagnostic({
                        providerId,
                        phase: `tailscale.${command}.enable`,
                        error,
                    }), ...(effectAttempted ? {} : { effectAttempted }) },
                };
            }

            return { state: 'unknown' };
        },
        disable: async ({ config, ctx, timeoutMs, deadline, signal }) => {
            if (readBuiltinRelayAccessProviderId(config.provider) !== providerId) {
                return;
            }
            await disableTailscaleRelayRoot(command, ctx, { timeoutMs, deadline, signal });
        },
        status: async ({ config, ctx, timeoutMs, deadline, signal }) => {
            if (!config || readBuiltinRelayAccessProviderId(config.provider) !== providerId) {
                return { state: 'unknown' };
            }

            const commandDeadline = resolveTailscaleRelayAccessDeadline({ timeoutMs, deadline, signal });
            let snapshot: Awaited<ReturnType<typeof runTailscaleStatusJson>>;
            try {
                snapshot = await runTailscaleStatusJson(
                    resolveTailscaleRelayAccessCommandParams(ctx, { timeoutMs, deadline: commandDeadline, signal }),
                    {
                        ...(ctx.runCommand ? { runCommand: ctx.runCommand } : {}),
                        ...(ctx.resolveCommandOnPath ? { resolveCommandOnPath: ctx.resolveCommandOnPath } : {}),
                    },
                );
            } catch (error) {
                return {
                    state: 'error',
                    details: createRelayAccessDiagnostic({
                        providerId,
                        phase: 'tailscale.status',
                        error,
                    }),
                };
            }

            // Signed in is not the same as usable. Serve/funnel config survives
            // `tailscale down`, so the configured HTTPS URL keeps printing while
            // the backend is stopped — reporting that as enabled tells the user a
            // relay is reachable from their other devices when nothing is
            // listening. Only a running backend may produce a shareUrl.
            if (!snapshot.running) {
                if (snapshot.daemonReachable && !snapshot.loggedIn) {
                    return {
                        state: 'needs_auth',
                        details: {
                            backendState: snapshot.backendState,
                            authUrl: snapshot.authUrl,
                        },
                    };
                }
                return {
                    state: 'disabled',
                    details: {
                        backendState: snapshot.backendState,
                        daemonReachable: snapshot.daemonReachable,
                        reason: 'tailscale_not_running',
                    },
                };
            }

            let nativeStatus: string;
            try {
                nativeStatus = await status(
                    resolveTailscaleRelayAccessCommandParams(ctx, { timeoutMs, deadline: commandDeadline, signal }),
                    {
                        ...(ctx.runCommand ? { runCommand: ctx.runCommand } : {}),
                        ...(ctx.resolveCommandOnPath ? { resolveCommandOnPath: ctx.resolveCommandOnPath } : {}),
                    },
                );
            } catch (error) {
                return {
                    state: 'error',
                    details: createRelayAccessDiagnostic({
                        providerId,
                        phase: `tailscale.${command}.status`,
                        error,
                    }),
                };
            }

            const address = readTailscaleServeAddress(nativeStatus, String(ctx.upstreamUrl ?? ''));
            if (!address) {
                return { state: 'disabled' };
            }
            if (privateExposure && address.exposure === 'funnel') {
                return { state: 'error', details: describeOpenFunnel(address.httpsUrl) };
            }
            // Only the tailnet reaches it: public access has yet to be opened.
            if (!privateExposure && address.exposure === 'serve') {
                return { state: 'disabled' };
            }

            return {
                state: 'enabled',
                shareUrl: address.httpsUrl,
            };
        },
    };
}
