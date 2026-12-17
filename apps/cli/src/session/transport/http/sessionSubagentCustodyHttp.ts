import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionSubagentCustodyCapabilityV1Schema, SessionSubagentCustodyMutationRequestV1Schema, SessionSubagentCustodyMutationResponseV1Schema, SessionSubagentCustodyPageV1Schema, type SessionSubagentCustodyPageV1, SessionSubagentCustodyRetirementRequestV1Schema, SessionSubagentCustodyRetirementResponseV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import type { SessionSubagentCustodyMutationRequestV1, SessionSubagentCustodyRecordV1, SessionSubagentCustodyScopeV1, PluginSourceCustodyV1 } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { SessionSubagentCustodyContentPageV1Schema, type SessionSubagentCustodyContentRecordV1 } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';

export class SessionSubagentCustodyHttpError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'SessionSubagentCustodyHttpError';
  }
}

function route(sessionId: string, suffix = ''): string {
  return `/v2/sessions/${encodeURIComponent(sessionId)}/subagents/custody${suffix}`;
}

function config(token: string, signal?: AbortSignal) {
  return {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    timeout: configuration.sessionControlHttpTimeoutMs,
    validateStatus: () => true,
    ...(signal ? { signal } : {}),
  };
}

function parse<T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data === undefined) throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
  return parsed.data;
}

function throwForStatus(status: number, data: unknown): never {
  const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(status, data);
  if (scopeDenial) throw new SessionSubagentCustodyHttpError(scopeDenial.errorCode);
  if (status === 401 || status === 403) throw new SessionSubagentCustodyHttpError('not_authenticated');
  if (status === 404) throw new SessionSubagentCustodyHttpError('plugin_subagent_durable_custody_unavailable');
  const error = data && typeof data === 'object' && !Array.isArray(data)
    ? Object.getOwnPropertyDescriptor(data, 'error')?.value
    : undefined;
  if (status === 409 && error === 'idempotency-conflict') throw new SessionSubagentCustodyHttpError('plugin_subagent_operation_conflict');
  if (status === 409 && error === 'capacity-exceeded') throw new SessionSubagentCustodyHttpError('plugin_subagent_idempotency_capacity_exceeded');
  if (status === 409 && error === 'cas-conflict') throw new SessionSubagentCustodyHttpError('plugin_subagent_revision_conflict');
  if (status === 409 && error === 'terminal-regression') throw new SessionSubagentCustodyHttpError('plugin_subagent_terminal_regression');
  if (status === 409 && error === 'source-retired') throw new SessionSubagentCustodyHttpError('plugin_subagent_source_retired');
  if (status === 409 && error === 'retirement-capacity-exceeded') throw new SessionSubagentCustodyHttpError('plugin_subagent_retirement_capacity_exceeded');
  throw new SessionSubagentCustodyHttpError('plugin_subagent_durable_custody_unavailable');
}

export async function probeSessionSubagentCustody(params: Readonly<{
  token: string; sessionId: string; signal?: AbortSignal;
}>): Promise<void> {
  const path = route(params.sessionId, '/capability');
  const response = await axios.get(`${resolveServerHttpBaseUrl()}${path}`, config(params.token, params.signal));
  if (response.status !== 200) throwForStatus(response.status, response.data);
  parse(SessionSubagentCustodyCapabilityV1Schema, response.data);
}

type SessionSubagentCustodyRead = Readonly<{
  token: string;
  sessionId: string;
  scope: SessionSubagentCustodyScopeV1;
  custodyKey: string;
  signal?: AbortSignal;
}>;

async function readSessionSubagentCustody(
  params: SessionSubagentCustodyRead,
  query: Readonly<{ after?: string; contentFor?: string }> = {},
): Promise<unknown> {
  const path = route(params.sessionId);
  const response = await axios.get(`${resolveServerHttpBaseUrl()}${path}`, {
    ...config(params.token, params.signal),
    params: {
      ...params.scope, sourceCustody: JSON.stringify(params.scope.sourceCustody), custodyKey: params.custodyKey,
      ...query,
    },
  });
  if (response.status !== 200) throwForStatus(response.status, response.data);
  return response.data;
}

export async function listSessionSubagentCustody(params: SessionSubagentCustodyRead): Promise<readonly SessionSubagentCustodyRecordV1[]> {
  const records: SessionSubagentCustodyRecordV1[] = [];
  let after: string | undefined;
  do {
    const page: SessionSubagentCustodyPageV1 = parse(SessionSubagentCustodyPageV1Schema,
      await readSessionSubagentCustody(params, after === undefined ? {} : { after }));
    if (after !== undefined && page.nextCursor !== undefined && page.nextCursor <= after) {
      throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
    }
    records.push(...page.records);
    after = page.nextCursor;
  } while (after !== undefined);
  return records;
}

export async function readSessionSubagentCustodyContent(
  params: SessionSubagentCustodyRead & Readonly<{ subagentId: string }>,
): Promise<SessionSubagentCustodyContentRecordV1 | null> {
  const { records } = parse(SessionSubagentCustodyContentPageV1Schema, await readSessionSubagentCustody(params, { contentFor: params.subagentId }));
  const record = records[0];
  if (!record) return null;
  if (record.subagentId !== params.subagentId) throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
  return record;
}

export async function mutateSessionSubagentCustody(params: Readonly<{
  token: string; sessionId: string; request: SessionSubagentCustodyMutationRequestV1; signal?: AbortSignal;
}>): Promise<Readonly<{ record: SessionSubagentCustodyRecordV1; replayed: boolean }>> {
  const request = parse(SessionSubagentCustodyMutationRequestV1Schema, params.request);
  const path = route(params.sessionId, '/mutations');
  const response = await axios.post(
    `${resolveServerHttpBaseUrl()}${path}`,
    request,
    config(params.token, params.signal),
  );
  if (response.status !== 200) throwForStatus(response.status, response.data);
  return parse(SessionSubagentCustodyMutationResponseV1Schema, response.data);
}

export async function retireSessionSubagentCustodySource(params: Readonly<{
  token: string; pluginId: string; sourceCustody: PluginSourceCustodyV1; signal?: AbortSignal;
}>): Promise<void> {
  const request = parse(SessionSubagentCustodyRetirementRequestV1Schema, {
    pluginId: params.pluginId,
    sourceCustody: params.sourceCustody,
  });
  const path = '/v2/session-subagents/custody/source-retirements';
  const response = await axios.post(
    `${resolveServerHttpBaseUrl()}${path}`,
    request,
    config(params.token, params.signal),
  );
  if (response.status !== 200) throwForStatus(response.status, response.data);
  parse(SessionSubagentCustodyRetirementResponseV1Schema, response.data);
}
