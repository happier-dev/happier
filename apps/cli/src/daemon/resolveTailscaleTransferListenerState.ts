import {
  runTailscaleServeDisable,
  runTailscaleServeStatus,
  runTailscaleStatusJson,
  tailscaleServeHttpsUrlForOwnedConfigFromStatus,
  type TailscaleStatusSnapshot,
} from '@happier-dev/cli-common/tailscale';

import type { DaemonTransferListenerState } from '@/api/types';
import { tailscaleCommandFailureDiagnostic } from '@/integrations/tailscale/tailscaleCommand';

type ResolveTailscaleTransferListenerStateDeps = Readonly<{
  runTailscaleStatusJson?: (params?: Readonly<{ env?: NodeJS.ProcessEnv; signal?: AbortSignal }>) => Promise<TailscaleStatusSnapshot>;
  runTailscaleServeStatus?: (params?: Readonly<{ env?: NodeJS.ProcessEnv; signal?: AbortSignal }>) => Promise<string>;
  runTailscaleServeDisable?: (params: Readonly<{ env?: NodeJS.ProcessEnv; signal?: AbortSignal; servePath?: string; httpsPort?: number }>) => Promise<void>;
}>;

function buildLoopbackTransferUrl(transferPort: number): string | null {
  const normalizedPort = Number.isFinite(transferPort) ? Math.trunc(transferPort) : 0;
  if (normalizedPort <= 0) {
    return null;
  }
  return `http://127.0.0.1:${normalizedPort}`;
}

export async function resolveTailscaleTransferListenerState(params: Readonly<{
  enabled: boolean;
  transferPort: number;
  servePath: string;
  httpsPort: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}> & ResolveTailscaleTransferListenerStateDeps): Promise<DaemonTransferListenerState> {
  const internalTransferUrl = buildLoopbackTransferUrl(params.transferPort);
  if (!internalTransferUrl) {
    return {
      enabled: params.enabled,
      configured: false,
      active: false,
      available: false,
    };
  }

  let status: TailscaleStatusSnapshot;
  try {
    status = await (params.runTailscaleStatusJson ?? runTailscaleStatusJson)({
      ...(params.env ? { env: params.env } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch (error) {
    const diagnostic = tailscaleCommandFailureDiagnostic(error);
    return {
      enabled: params.enabled,
      configured: false,
      active: false,
      available: false,
      ...(diagnostic ? { diagnostic } : {}),
    };
  }

  // `loggedIn` is the wrong question: serve config outlives `tailscale down`,
  // so a signed-in machine with a stopped backend would keep publishing a
  // configured transfer listener that no other device can reach. `available`
  // then reports whether tailscaled answered at all, which is what the daemon
  // previously learned from a thrown status error.
  if (!status.running) {
    return {
      enabled: params.enabled,
      configured: false,
      active: false,
      available: status.daemonReachable,
    };
  }

  params.signal?.throwIfAborted();
  let serveStatus = '';
  try {
    serveStatus = await (params.runTailscaleServeStatus ?? runTailscaleServeStatus)({
      ...(params.env ? { env: params.env } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch (error) {
    const diagnostic = tailscaleCommandFailureDiagnostic(error);
    return {
      enabled: params.enabled,
      configured: false,
      active: false,
      available: false,
      ...(diagnostic ? { diagnostic } : {}),
    };
  }

  const configured = Boolean(
    tailscaleServeHttpsUrlForOwnedConfigFromStatus({
      serveStatusText: serveStatus,
      internalServerUrl: internalTransferUrl,
      servePath: params.servePath,
      httpsPort: params.httpsPort,
    }),
  );

  if (!params.enabled && configured) {
    params.signal?.throwIfAborted();
    try {
      await (params.runTailscaleServeDisable ?? runTailscaleServeDisable)({
        ...(params.env ? { env: params.env } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        servePath: params.servePath,
        httpsPort: params.httpsPort,
      });
      return {
        enabled: false,
        configured: false,
        active: false,
        available: true,
      };
    } catch (error) {
      const diagnostic = tailscaleCommandFailureDiagnostic(error);
      // Keep reporting the configured mapping when best-effort removal failed.
      return {
        enabled: false,
        configured: true,
        active: false,
        available: true,
        ...(diagnostic ? { diagnostic } : {}),
      };
    }
  }

  return {
    enabled: params.enabled,
    configured,
    active: false,
    available: true,
  };
}
