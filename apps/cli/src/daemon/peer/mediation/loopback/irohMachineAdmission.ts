import type { Socket } from 'node:net';
import { verifyProviderBrokerActionRouteGrantV3, verifyProviderBrokerQuotaRouteGrantV4 } from '../verifyProviderBrokerRouteGrantV1';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { IrohEndpointIdV1Schema } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { IrohMachineHandshakeV1Schema } from '@happier-dev/protocol/connectivity/iroh/machineHandshakeV1';
import { IrohProviderBrokerHandshakeSchema, type IrohProviderBrokerHandshake } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RunnerBrokerReadinessRequestV1Schema } from '@happier-dev/protocol/ephemeralRunner/brokerReadinessRequestV1';
import type { IrohMachineCarrierFlowV1, IrohMachineHandshakeV1, RunnerBrokerReadinessRequestV1 } from '@happier-dev/protocol';
import {
  IROH_MACHINE_ADMISSION_PATH,
  IROH_MACHINE_APPLICATION_CAPABILITY_HEADER,
  IROH_MACHINE_APPLICATION_PORT_HEADER,
  IROH_MACHINE_REMOTE_ENDPOINT_HEADER,
} from '@happier-dev/iroh-native/node';

import {
  verifyMachineCarrierHandshakeV1,
  type MachineCarrierRole,
} from '../../iroh/machineCarrier';
import {
  providerBrokerRouteGrantExpectedBindingV1,
  verifyProviderBrokerRouteGrantV1,
  verifyProviderBrokerRouteGrantV2,
  providerBrokerRouteGrantExpectedBindingV2,
} from '../verifyProviderBrokerRouteGrantV1';
import type { DirectRouteGrantTrustRoot } from '../verifyDirectRouteGrant';
import { logger } from '@/ui/logger';
import {
  isFirstBytesLocalCapability,
  startFirstBytesLocalCapabilityProxy,
  type FirstBytesLocalCapabilityProxy,
} from './firstBytesLocalCapability';

type PortTarget = Readonly<{ port: number; localCapability?: string }>;
type RunnerReadinessTarget = PortTarget | Readonly<{ acceptSocket: (socket: Socket) => void }>;
type ResolveTarget<T> = T | null | Promise<T | null>;

/**
 * Explicit machine-Iroh admission configuration for the peer-mediation loopback app
 * (lane-06 I9). The admission route exists only while this config is supplied; the
 * native `happier/machine/1` acceptor POSTs the canonical handshake JSON to the fixed
 * admission path with the authenticated remote EndpointId header and admits a stream
 * only on a 2xx response echoing that exact header.
 */
export type PeerMediationLoopbackIrohMachineAdmissionOptions = Readonly<{
  /** Local Iroh endpoint identity bound into every admitted handshake. */
  localEndpointId: string;
  /** Local role of this side (`initiator` dials, `acceptor` listens). */
  role: MachineCarrierRole;
  /** Precise admitted carrier flows; a handshake flow outside this list fails closed. */
  allowedFlows: readonly IrohMachineCarrierFlowV1[];
  /** Current Home-published signing roots; resolved at admission so rotation needs no restart. */
  resolveTrustRoots?: () => readonly DirectRouteGrantTrustRoot[];
  /**
   * Selects the existing local application owner for this already-verified
   * stream. The peer never supplies a destination: native Rust accepts only
   * this trusted response port and always connects to 127.0.0.1.
   */
  resolveApplicationTarget: (input: Readonly<{
    handshake: IrohMachineHandshakeV1;
    authenticatedRemoteEndpointId: string;
    signal: AbortSignal;
  }>) => Readonly<{ port: number; localCapability?: string }> | null
    | Promise<Readonly<{ port: number; localCapability?: string }> | null>;
  /**
   * Provider-broker application admission is a separate authority from the
   * same-account machine grant. The callback is intentionally required for
   * this branch so the resource/Session owner can recheck current state before
   * exposing the local managed-provider port; a broker envelope alone never
   * selects a destination.
   */
  resolveProviderBrokerApplicationTarget?: (input: Readonly<{
    handshake: VerifiedIrohProviderBrokerHandshake;
    authenticatedRemoteEndpointId: string;
    signal: AbortSignal;
  }>) => Readonly<{ port: number; localCapability?: string }> | null
    | Promise<Readonly<{ port: number; localCapability?: string }> | null>;
  /** Activation-bound, non-inference application target. The resolver carries
   * the Home result into the fixed route after authorizing the handshake. */
  resolveRunnerBrokerReadinessApplicationTarget?: (input: Readonly<{
    request: RunnerBrokerReadinessRequestV1;
    authenticatedRemoteEndpointId: string;
    localEndpointId: string;
    signal: AbortSignal;
  }>) => ResolveTarget<RunnerReadinessTarget>;
}>;

export type RegisterPeerMediationIrohMachineAdmissionRouteOptions = Readonly<{
  admission: PeerMediationLoopbackIrohMachineAdmissionOptions;
  accountId: string;
  machineId: string;
  trustRoots: readonly DirectRouteGrantTrustRoot[];
  nowMs: () => number;
}>;

/**
 * One stable rejection for every admission failure (missing/duplicate/malformed
 * header, malformed body, grant/proof/expiry/account/machine/endpoint/role/flow
 * mismatch): no reason codes, no secret detail, and no endpoint echo the native
 * acceptor could mistake for admission.
 */
const IROH_MACHINE_ADMISSION_REJECT_STATUS = 403;

/** Process-local proof that this exact handshake passed the carrier's grant verifier. */
class VerifiedIrohProviderBrokerHandshake {
  readonly #handshake: IrohProviderBrokerHandshake;

  private constructor(handshake: IrohProviderBrokerHandshake) {
    this.#handshake = handshake;
  }

  get value(): IrohProviderBrokerHandshake {
    return this.#handshake;
  }

  static verify(handshake: IrohProviderBrokerHandshake, context: Readonly<{
    trustRoots: readonly DirectRouteGrantTrustRoot[];
    nowMs: number;
    authenticatedRemoteEndpointId: string;
  }>): VerifiedIrohProviderBrokerHandshake | null {
    const verification = handshake.v === 4 ? verifyProviderBrokerQuotaRouteGrantV4({
      ...context,
      authority: handshake.authority,
    }) : handshake.v === 3 ? verifyProviderBrokerActionRouteGrantV3({
      ...context,
      authority: handshake.authority,
    }) : handshake.v === 2 ? verifyProviderBrokerRouteGrantV2({
      ...context,
      authority: handshake.authority,
      enforceExpiry: false,
      expected: providerBrokerRouteGrantExpectedBindingV2(handshake.authority),
    }) : verifyProviderBrokerRouteGrantV1({
      ...context,
      authority: handshake.authority,
      // Only model streams can use expired grants for claim release.
      enforceExpiry: 'scope' in handshake.authority.payload,
      expected: providerBrokerRouteGrantExpectedBindingV1(handshake.authority),
    });
    return verification.valid ? new VerifiedIrohProviderBrokerHandshake(handshake) : null;
  }
}

export type { VerifiedIrohProviderBrokerHandshake };

async function resolveWhileAdmissionRequestIsOpen<T>(
  request: FastifyRequest,
  resolve: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  const onAborted = () => abort.abort(new Error('iroh_machine_admission_client_closed'));
  request.raw.once('aborted', onAborted);
  request.raw.socket.once('close', onAborted);
  if (request.raw.aborted) onAborted();
  try {
    const value = await resolve(abort.signal);
    abort.signal.throwIfAborted();
    return value;
  } finally {
    request.raw.off('aborted', onAborted);
    request.raw.socket.off('close', onAborted);
  }
}

export function registerPeerMediationIrohMachineAdmissionRoute(
  app: FastifyInstance,
  options: RegisterPeerMediationIrohMachineAdmissionRouteOptions,
): void {
  const activeCapabilityProxies = new Set<FirstBytesLocalCapabilityProxy>();
  app.addHook('onClose', async () => {
    await Promise.all([...activeCapabilityProxies].map(async (proxy) => await proxy.close()));
    activeCapabilityProxies.clear();
  });
  const remoteEndpointHeaderName = IROH_MACHINE_REMOTE_ENDPOINT_HEADER.toLowerCase();
  app.post(IROH_MACHINE_ADMISSION_PATH, async (request, reply) => {
    const parsedProviderBrokerHandshake = IrohProviderBrokerHandshakeSchema.safeParse(request.body);
    const isProviderBroker = parsedProviderBrokerHandshake.success;
    const refuse = (reason: 'transport_identity_invalid' | 'resolver_unavailable' | 'binding_invalid'
      | 'grant_invalid' | 'target_unavailable' | 'target_failed' | 'request_aborted', error?: unknown) => {
      // Typed codes only: the refusal is otherwise silent on this side and
      // surfaces to the initiator as a bare stream EOF.
      const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code : undefined;
      const workspaceSyncIngressRefusal = error && typeof error === 'object'
        && 'workspaceSyncIngressRefusal' in error && typeof error.workspaceSyncIngressRefusal === 'string'
        ? error.workspaceSyncIngressRefusal : undefined;
      const flow = (request.body as { flow?: unknown } | null)?.flow;
      try {
        if (isProviderBroker) logger.warnLocalFile('[ProviderBroker] Machine stream admission refused', { reason });
        else logger.warnLocalFile('[PeerMediation] Machine stream admission refused', {
          reason, ...(typeof flow === 'string' ? { flow } : {}), ...(code ? { errorCode: code } : {}),
          ...(workspaceSyncIngressRefusal ? { workspaceSyncIngressRefusal } : {}) });
      } catch { /* Preserve the admission refusal if logging is unavailable. */ }
      return reply.code(IROH_MACHINE_ADMISSION_REJECT_STATUS).send();
    };
    // The Iroh transport supplies exactly one authenticated remote EndpointId. Node folds
    // duplicate header lines into one comma-separated value, which the strict endpoint
    // grammar (single 32-byte identity) rejects together with empty/malformed values.
    const headerValue = request.headers[remoteEndpointHeaderName];
    const headerValues = Array.isArray(headerValue) ? headerValue : [headerValue];
    const authenticatedRemoteEndpointId = headerValues.length === 1
      && typeof headerValues[0] === 'string'
      && IrohEndpointIdV1Schema.safeParse(headerValues[0]).success
      ? headerValues[0]
      : undefined;
    if (authenticatedRemoteEndpointId === undefined) {
      return refuse('transport_identity_invalid');
    }

    // The canonical handshake schema is the single wire definition; parsing it here gates
    // the admitted operation flow. The pure verifier below re-validates the same body
    // through that one schema, so there is no second handshake parser or grant verifier.
    const parsedHandshake = IrohMachineHandshakeV1Schema.safeParse(request.body);
    const parsedRunnerReadiness = RunnerBrokerReadinessRequestV1Schema.safeParse(request.body);
    if (
      (!parsedHandshake.success || !options.admission.allowedFlows.includes(parsedHandshake.data.flow))
      && (!isProviderBroker || options.admission.resolveProviderBrokerApplicationTarget === undefined)
      && (!parsedRunnerReadiness.success || options.admission.resolveRunnerBrokerReadinessApplicationTarget === undefined)
    ) return refuse('resolver_unavailable');

    // Authorization stays purpose-owned below. Once verified, every purpose
    // shares the same target validation and cancellation-through-reply custody.
    let admissionSignal: AbortSignal | undefined;
    const admitApplicationTarget = (
      resolveTarget: (signal: AbortSignal) => ResolveTarget<RunnerReadinessTarget>,
      finiteTransfer = false,
    ) => resolveWhileAdmissionRequestIsOpen(request, async (signal) => {
      admissionSignal = signal;
      const target = await resolveTarget(signal);
      if (!target) return refuse('target_unavailable');
      const socketTarget = 'acceptSocket' in target;
      if (!socketTarget && (
        !Number.isInteger(target.port)
        || target.port < 1
        || target.port > 65_535
        || (target.localCapability !== undefined && !isFirstBytesLocalCapability(target.localCapability))
      )) return refuse('target_unavailable');
      let applicationTarget: PortTarget;
      if (socketTarget || (!finiteTransfer && target.localCapability === undefined)) {
        const proxy = await startFirstBytesLocalCapabilityProxy({
          ...(socketTarget ? { acceptSocket: target.acceptSocket } : { targetPort: target.port }),
          abortSignalUntilClaimed: signal,
        });
        activeCapabilityProxies.add(proxy);
        void proxy.closed.finally(() => activeCapabilityProxies.delete(proxy));
        applicationTarget = proxy;
      } else {
        applicationTarget = target;
      }
      signal.throwIfAborted();
      // Prepared finite transfers optionally supply their own capability when
      // a publication binds its bytes to this exact verified carrier.
      const response = reply.code(204)
        .header(IROH_MACHINE_REMOTE_ENDPOINT_HEADER, authenticatedRemoteEndpointId)
        .header(IROH_MACHINE_APPLICATION_PORT_HEADER, String(applicationTarget.port));
      if (applicationTarget.localCapability !== undefined) {
        response.header(IROH_MACHINE_APPLICATION_CAPABILITY_HEADER, applicationTarget.localCapability);
      }
      return response.send();
    });

    try {
      if (parsedRunnerReadiness.success) {
        const readiness = parsedRunnerReadiness.data;
        if (
          options.admission.role !== 'acceptor'
          || readiness.initiator.endpointId !== authenticatedRemoteEndpointId
          || readiness.target.machineId !== options.machineId
          || readiness.target.endpointId !== options.admission.localEndpointId
        ) return refuse('binding_invalid');
        return await admitApplicationTarget((signal) => (
          options.admission.resolveRunnerBrokerReadinessApplicationTarget!({
            request: readiness,
            authenticatedRemoteEndpointId,
            localEndpointId: options.admission.localEndpointId,
            signal,
          })
        ));
      }
      if (isProviderBroker) {
        // The carrier binds and authenticates the grant. The application
        // callback owns resource/consumer state and local target selection.
        const providerHandshake = parsedProviderBrokerHandshake.data;
        if (
          options.admission.role !== 'acceptor'
          || providerHandshake.authority.payload.target.custodianAccountId !== options.accountId
          || providerHandshake.authority.payload.target.machineId !== options.machineId
          || providerHandshake.authority.payload.target.endpointId !== options.admission.localEndpointId
          || providerHandshake.authority.payload.initiator.endpointId !== authenticatedRemoteEndpointId
        ) return refuse('binding_invalid');
        const handshake = VerifiedIrohProviderBrokerHandshake.verify(providerHandshake, {
          trustRoots: options.admission.resolveTrustRoots?.() ?? options.trustRoots,
          nowMs: options.nowMs(),
          authenticatedRemoteEndpointId,
        });
        if (!handshake) return refuse('grant_invalid');
        return await admitApplicationTarget((signal) => (
          options.admission.resolveProviderBrokerApplicationTarget!({
            handshake,
            authenticatedRemoteEndpointId,
            signal,
          })
        ));
      }
      // Prepared transfers and Sync targets own IO. Their Home-signed actor
      // can differ from the listener's custodian; the verifier still proves
      // that actor, ephemeral key and the authenticated exact endpoints.
      const preparedTargetActor = options.admission.role === 'acceptor' && parsedHandshake.success
        && (parsedHandshake.data.flow === 'workspace_sync'
          || parsedHandshake.data.flow === 'finite_transfer' && parsedHandshake.data.initiator.kind === 'account_client');
      // Home admits A/B Machine access for this actor. B's inner TCP owner
      // admits its exact local export before any destination is dialed.
      const serviceExportActor = parsedHandshake.success && parsedHandshake.data.flow === 'tcp_tunnel'
        && parsedHandshake.data.grant.payload.scope.kind === 'tcp_tunnel'
        && parsedHandshake.data.grant.payload.scope.serviceExport !== undefined;
      const verified = verifyMachineCarrierHandshakeV1({
        handshake: request.body,
        accountId: preparedTargetActor || serviceExportActor ? parsedHandshake.data.grant.payload.accountId : options.accountId,
        machineId: options.machineId,
        localEndpointId: options.admission.localEndpointId,
        role: options.admission.role,
        trustRoots: options.admission.resolveTrustRoots?.() ?? options.trustRoots,
        nowMs: options.nowMs(),
        authenticatedRemoteEndpointId,
      });
      return await admitApplicationTarget((signal) => (
        options.admission.resolveApplicationTarget({
          handshake: verified.handshake,
          authenticatedRemoteEndpointId: verified.remoteEndpointId,
          signal,
        })
      ), verified.handshake.flow === 'finite_transfer');
    } catch (error) {
      return refuse(admissionSignal?.aborted || error instanceof Error && error.name === 'AbortError'
        ? 'request_aborted' : 'target_failed', error);
    }
  });
}
