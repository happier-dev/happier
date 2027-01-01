import { ActionFailureCauseV1AnswerSchema } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { normalizeProviderOriginRelativePathSyntax } from '@happier-dev/protocol/providers/safety/url';
import { selectProviderRuntimeCredentialTransportV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { AgentModelOptionValueIdSchema } from '@happier-dev/protocol/models/descriptor';
import { ProviderModelIdSchema } from '@happier-dev/protocol/providers/ids';
import type { AgentProviderRequirementsV1, ProviderCredentialTransportV1, ProviderWireProtocol } from '@happier-dev/protocol';
import { TeamCredentialBrokerApplicationFailureCodeV1Schema, type TeamCredentialBrokerApplicationFailureCodeV1 } from '@happier-dev/protocol/teams/credentials/externalProviderApiV1';
import { MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { logger } from '@/ui/logger';
import {
  PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, PROVIDER_BROKER_ENDPOINT_PATH_HEADER,
  PROVIDER_BROKER_MODEL_ID_HEADER,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';
export { PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER, PROVIDER_BROKER_ENDPOINT_PATH_HEADER,
  PROVIDER_BROKER_CLOSE_REQUEST_ID_HEADER, PROVIDER_BROKER_MODEL_ID_HEADER,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';

/** The worker authenticates to the carrier, independently of upstream auth. */
function selectProviderBrokerLocalCredentialTransport(protocol: ProviderWireProtocol, agent: AgentProviderRequirementsV1): ProviderCredentialTransportV1 | null {
  // Prefer standard Bearer auth. Raw-key-only native clients use their declared
  // header; the carrier authenticates and removes all these local credentials.
  const destinations = [
    { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
    { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
    { kind: 'httpHeader', name: 'x-goog-api-key', format: 'raw' },
  ] as const;
  for (const destination of destinations) {
    const transport = selectProviderRuntimeCredentialTransportV1({ agent, protocol,
      transports: [{ id: 'team-provider-broker-local-capability-v1', protocols: [protocol], uses: ['runtime'], destination }] });
    if (transport) return transport;
  }
  return null;
}

/** Broker compatibility describes the local consumer credential, independently of upstream auth. */
export function resolveProviderBrokerLocalCredential(protocol: ProviderWireProtocol, agent: AgentProviderRequirementsV1) {
  const transport = selectProviderBrokerLocalCredentialTransport(protocol, agent);
  if (!transport) {
    const code = 'provider_credential_transport_unavailable' as const;
    return { ok: false as const, error: { ...createProviderErrorV1(code), code } };
  }
  const transports: [ProviderCredentialTransportV1] = [transport];
  return { ok: true as const, credential: { kind: 'apiKey' as const, required: true as const, slotId: 'apiKey' as const, transports } };
}

export function teamCredentialBrokerLocalCredentialTransport(protocol: ProviderWireProtocol, agent: AgentProviderRequirementsV1): ProviderCredentialTransportV1 {
  const result = resolveProviderBrokerLocalCredential(protocol, agent);
  if (!result.ok) throw new SessionTeamCredentialLaunchUnavailableError(result.error.code);
  return result.credential.transports[0];
}

/** Host-private members of the existing signed broker application. They are not
 * part of a Provider's `/v1` surface and never reach Provider dispatch. */
const PROVIDER_BROKER_DEFAULT_EFFORT_HEADER = 'x-happier-provider-broker-default-effort';
export const PROVIDER_BROKER_RUNNABLE_EFFORTS_HEADER = 'x-happier-provider-broker-runnable-efforts' as const;
/** UTF-8 percent-encoded model identity for local Fetch, whose headers cannot carry arbitrary Unicode. */
export const PROVIDER_BROKER_MODEL_ID_UTF8_HEADER = 'x-happier-provider-model-id-utf8' as const;

function readProviderBrokerPrivateHeader(headers: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  return Object.entries(headers ?? {}).find(([candidate]) => candidate.toLowerCase() === name)?.[1];
}

function parseProviderBrokerModelId(value: string): string | null {
  const parsed = ProviderModelIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Keep the existing raw carrier for Fetch ByteString values. */
export function encodeProviderBrokerModelIdHeaders(modelId: string): Readonly<Record<string, string>> {
  return /^[\x00-\xff]*$/u.test(modelId)
    ? { [PROVIDER_BROKER_MODEL_ID_HEADER]: modelId }
    : { [PROVIDER_BROKER_MODEL_ID_UTF8_HEADER]: encodeURIComponent(modelId) };
}

/** Reads either private model-id carrier exactly; two differing declarations are refused. */
export function readProviderBrokerModelIdHeader(headers: Readonly<Record<string, string>> | undefined): string | null {
  const raw = readProviderBrokerPrivateHeader(headers, PROVIDER_BROKER_MODEL_ID_HEADER);
  const encoded = readProviderBrokerPrivateHeader(headers, PROVIDER_BROKER_MODEL_ID_UTF8_HEADER);
  const rawModelId = raw === undefined ? undefined : parseProviderBrokerModelId(raw);
  if (rawModelId === null) return null;

  let utf8ModelId: string | null | undefined;
  if (encoded !== undefined) {
    try { utf8ModelId = parseProviderBrokerModelId(decodeURIComponent(encoded)); }
    catch { return null; }
    if (utf8ModelId === null) return null;
  }
  if (rawModelId !== undefined && utf8ModelId !== undefined && rawModelId !== utf8ModelId) return null;
  return rawModelId ?? utf8ModelId ?? null;
}

export const PROVIDER_BROKER_PRIVATE_CLOSE_PATH =
  '/v1/_happier/provider-broker/close' as const;
export const PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH =
  '/v1/_happier/provider-broker/endpoint' as const;

/** Both Account and Team applications project the admitted runtime endpoint,
 * never a protocol-derived prefix or the upstream origin/credential. */
export function projectProviderBrokerEndpointMetadata(
  endpointUrl: string | null,
  reasoningEffortDefault?: string,
): ManagedServiceResponse | null {
  if (!endpointUrl) return null;
  try {
    const endpoint = new URL(endpointUrl);
    if (endpoint.search || endpoint.hash) return null;
    const path = normalizeProviderOriginRelativePathSyntax(endpoint.pathname);
    return { ok: true, status: 204, statusText: 'No Content',
      headers: { [PROVIDER_BROKER_ENDPOINT_PATH_HEADER]: path,
        ...(reasoningEffortDefault === undefined ? {}
          : { [PROVIDER_BROKER_DEFAULT_EFFORT_HEADER]: encodeURIComponent(reasoningEffortDefault) }) }, body: null };
  } catch { return null; }
}

/** One reader for the private broker projection, shared by both consumers. */
export async function readProviderBrokerEndpointUrl(input: Readonly<{
  localOrigin: string;
  headers: Readonly<Record<string, string>>;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  onReasoningEffortDefault?: (value: string) => void;
  onRefusal?: (code: TeamCredentialBrokerApplicationFailureCodeV1, failureCause?: ActionFailureCauseV1) => void;
}>): Promise<string> {
  const response = await fetchWithCredentialRedirectRefusal(new URL(PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH, input.localOrigin).href, {
    method: 'GET', headers: input.headers, signal: input.signal,
  }, input.fetchImpl, new Set([MACHINE_HTTP_LOCAL_CAPABILITY_HEADER]));
  const declaredPath = response.headers.get(PROVIDER_BROKER_ENDPOINT_PATH_HEADER);
  if (response.status !== 204 || declaredPath === null) {
    const code = response.headers.get(PROVIDER_BROKER_APPLICATION_ERROR_CODE_HEADER);
    const brokerReason = TeamCredentialBrokerApplicationFailureCodeV1Schema.safeParse(code);
    let failureCause: ActionFailureCauseV1 | undefined;
    if (response.status !== 204) {
      try {
        const body: unknown = await response.json();
        const error = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
        const cause = ActionFailureCauseV1AnswerSchema.safeParse(error && typeof error === 'object'
          && 'failureCause' in error ? error.failureCause : undefined);
        if (cause.success) failureCause = cause.data;
      } catch { /* Optional diagnostics cannot replace the typed refusal. */ }
      if (brokerReason.success) input.onRefusal?.(brokerReason.data, failureCause);
    }
    logger.warnLocalFile('[ProviderBroker] Endpoint metadata refused', {
      httpStatus: response.status, hasEndpointPath: declaredPath !== null,
      brokerReasonCode: brokerReason.success ? brokerReason.data : null,
    });
    throw new SessionTeamCredentialLaunchUnavailableError(response.status === 204
      ? 'provider_endpoint_unavailable' : brokerReason.success ? brokerReason.data : 'broker_unavailable',
      'binding', failureCause ? { failureCause } : undefined);
  }
  const path = normalizeProviderOriginRelativePathSyntax(declaredPath);
  input.signal.throwIfAborted();
  const value = response.headers.get(PROVIDER_BROKER_DEFAULT_EFFORT_HEADER);
  if (value !== null && input.onReasoningEffortDefault) {
    const effort = AgentModelOptionValueIdSchema.parse(decodeURIComponent(value));
    input.onReasoningEffortDefault(effort);
  }
  return new URL(path, input.localOrigin).href;
}
