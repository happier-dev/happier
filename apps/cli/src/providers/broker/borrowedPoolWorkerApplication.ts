import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { isDeepStrictEqual } from 'node:util';

import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import type { ProviderBrokerOpenRequestV1, ProviderBrokerOpenResponseV1 } from '@happier-dev/protocol';
import { SessionRuntimeTeamCredentialDenialDetailsV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import type { ProviderBrokerMachineCarrierTunnel } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { logger } from '@/ui/logger';
import {
  PROVIDER_BROKER_POOL_USAGE_EVENT_HEADER,
  readTrustedProviderBrokerApplicationFailure,
  type SessionBrokerApplicationOutcomeRecorder,
} from './providerBrokerApplicationFailure';
import type { ProviderBrokerRequestHandlerResult } from './providerBrokerRequestHandler';

type Opened = Extract<ProviderBrokerOpenResponseV1, { ok: true }>;
type Tunnel = ProviderBrokerMachineCarrierTunnel;

async function requestTunnel(tunnel: Tunnel, request: ManagedServiceRequest): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.set(MACHINE_HTTP_LOCAL_CAPABILITY_HEADER, tunnel.localCapability);
  return await fetchWithCredentialRedirectRefusal(
    `http://127.0.0.1:${tunnel.localPort}${request.pathAndQuery}`,
    { method: request.method, headers, body: request.body && Buffer.from(request.body), signal: request.signal },
  );
}

function responseBody(response: Response, finished?: () => void): ReadableStream<Uint8Array> | null {
  if (!response.body) {
    finished?.();
    return null;
  }
  if (!finished) return response.body;
  const reader = response.body.getReader();
  const finish = () => {
    reader.releaseLock();
    finished();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const result = await reader.read().catch((error: unknown) => {
        finish();
        throw error;
      });
      if (result.done) {
        controller.close();
        finish();
      } else {
        controller.enqueue(result.value);
      }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); }
      finally { finish(); }
    },
  });
}

async function projectResponse(response: Response, onFinished?: () => void): Promise<ProviderBrokerRequestHandlerResult> {
  const headers = Object.fromEntries(response.headers);
  const failure = readTrustedProviderBrokerApplicationFailure(response.status, headers);
  if (failure) {
    try {
      const body: unknown = await response.json().catch(() => null);
      const error = body && typeof body === 'object' && Reflect.get(body, 'error');
      const cause = ActionFailureCauseV1AnswerSchema.safeParse(error && typeof error === 'object' && Reflect.get(error, 'failureCause'));
      return cause.success ? { ...failure, failureCause: cause.data } : failure;
    } finally { onFinished?.(); }
  }
  // Fetch decodes content codings at the trusted loopback hop.
  delete headers['content-encoding'];
  delete headers['content-length'];
  return {
    ok: true,
    response: { ok: response.ok, status: response.status, statusText: response.statusText,
      headers, body: responseBody(response, onFinished) },
  };
}

/** The Agent sees one endpoint. Only the authenticated worker opens another
 * Resource, and only on a completed local pool admission from that carrier. */
export function createBorrowedPoolWorkerApplication(input: Readonly<{
  pool: Opened;
  poolRequest: ProviderBrokerOpenRequestV1;
  tunnel: Tunnel;
  openBroker(request: ProviderBrokerOpenRequestV1, signal: AbortSignal): Promise<ProviderBrokerOpenResponseV1>;
  openTunnel(request: Readonly<{
    brokerOpen: Opened;
    openedForThisDial: true;
    signal: AbortSignal;
    refreshBrokerOpen(signal?: AbortSignal): Promise<ProviderBrokerOpenResponseV1>;
  }>): Promise<Tunnel>;
  beginRequest?: () => SessionBrokerApplicationOutcomeRecorder | undefined;
}>) {
  // Closing a request's listener releases its stream. The retained operation
  // is retired once at binding teardown, including across member rotation.
  const retireByMachine = new Map<string, () => Promise<void>>();
  const controller = new AbortController();
  return {
    async request(request: ManagedServiceRequest & Readonly<{ signal: AbortSignal }>): Promise<ProviderBrokerRequestHandlerResult> {
      const record = input.beginRequest?.();
      const signal = AbortSignal.any([controller.signal, request.signal]);
      const requestOnCarrier = { ...request, signal };
      const unavailable = { ok: false as const, reasonCode: 'broker_unavailable' as const };
      let result: ProviderBrokerRequestHandlerResult;
      try {
        const response = await requestTunnel(input.tunnel, requestOnCarrier);
        const usageEventId = response.status === 204 ? response.headers.get(PROVIDER_BROKER_POOL_USAGE_EVENT_HEADER) : null;
        if (!usageEventId) {
          result = await projectResponse(response);
        } else {
          const reopen = (nextSignal = signal) => input.openBroker({
            ...input.poolRequest, poolMember: { authority: input.pool.authority, usageEventId },
          }, nextSignal);
          const opened = await reopen();
          if (!opened.ok) {
            result = opened;
          } else {
            const upstream = opened.authority.payload;
            const pool = input.pool.authority.payload;
            if (upstream.connectedPool || upstream.poolRequest?.resourceId !== pool.resourceId
              || upstream.poolRequest.usageEventId !== usageEventId
              || upstream.initiatorTokenEpoch !== pool.initiatorTokenEpoch
              || !isDeepStrictEqual(upstream.initiator, pool.initiator)
              || !isDeepStrictEqual(upstream.application, pool.application)
              || !isDeepStrictEqual(upstream.consumer, pool.consumer)
              || upstream.executionRunOccurrenceId !== pool.executionRunOccurrenceId) {
              result = { ok: false, reasonCode: 'transport_identity_mismatch' };
            } else {
              const upstreamTunnel = await input.openTunnel({
                brokerOpen: opened, openedForThisDial: true, signal, refreshBrokerOpen: reopen,
              });
              const closed = () => { void upstreamTunnel.close().catch(error => {
                logger.warnLocalFile('[provider-broker-application]', { stage: 'pool_stream_cleanup', errorClass: error instanceof Error ? error.name : 'Error' });
              }); };
              try {
                signal.throwIfAborted();
                retireByMachine.set(upstream.target.machineId, upstreamTunnel.retire);
                result = await projectResponse(await requestTunnel(upstreamTunnel, requestOnCarrier), closed);
              } catch (error) {
                closed();
                throw error;
              }
            }
          }
        }
      } catch {
        signal.throwIfAborted();
        result = unavailable;
      }
      if (record && !signal.aborted) {
        const denial = result.ok ? null : SessionRuntimeTeamCredentialDenialDetailsV1Schema.safeParse({
          v: 1, resourceId: input.poolRequest.resourceId, reasonCode: result.reasonCode,
          ...(result.usageLimit ? { usageLimit: result.usageLimit } : {}),
        });
        record(denial?.success ? denial.data : null);
      }
      return result;
    },
    async cleanup(): Promise<void> {
      controller.abort();
      await Promise.all([...retireByMachine].map(async ([machineId, retire]) => {
        await retire();
        retireByMachine.delete(machineId);
      }));
    },
  };
}
