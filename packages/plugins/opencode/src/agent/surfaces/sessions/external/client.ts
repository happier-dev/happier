import {
  readManagedServiceEndpointUrl,
  type ManagedServiceEndpointUrlRejection,
} from '@happier-dev/plugin-sdk/managed-services';
import type {
  AgentExternalSessionSource,
  AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';
import type { OpenCodeNativeFetch } from '../../../runtime/server/transport.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import {
  normalizeOpenCodeV2Message,
  normalizeOpenCodeV2Messages,
  normalizeOpenCodeV2SessionInfo,
  readOpenCodeV2ActiveSessionStatusMap,
  readOpenCodeV2Data,
  readOpenCodeV2MessagePage,
  readOpenCodeV2SessionListPage,
} from '../../../runtime/server/openCodeV2Wire.js';
import { readNonBlankOpaqueIdentifier } from '../../../runtime/server/openCodeParsing.js';
import { createManagedEndpointFetch } from './managedEndpointFetch.js';

export type OpenCodeExternalSessionSourceValidationResult =
  | Readonly<{ ok: true; source: OpenCodeExternalSessionSource }>
  | Readonly<{ ok: false; error: string }>;

export type OpenCodeExternalSessionSource = AgentExternalSessionSource & Readonly<{
  kind: 'opencodeServer';
  baseUrl?: string;
  directory?: string;
  managedEndpoint?: true;
}>;

export function describeOpenedOpenCodeTranscriptSource(
  directory: string,
  baseUrl?: string,
): OpenCodeExternalSessionSource | null {
  const resolved = validateOpenCodeExternalSessionsSource({
    source: { kind: 'opencodeServer', directory, ...(baseUrl ? { baseUrl } : { managedEndpoint: true }) },
    baseUrlAuthority: 'canonical',
  });
  return resolved.ok ? resolved.source : null;
}

export function projectOpenCodeExternalSessionSource(
  source: AgentExternalSessionSource,
): OpenCodeExternalSessionSource | null {
  return source.kind === 'opencodeServer'
    ? { ...source, kind: 'opencodeServer' }
    : null;
}

/**
 * Where a session listing continues from, in the only terms each OpenCode
 * generation actually offers.
 *
 * V1's `/experimental/session` takes a numeric `cursor` compared against
 * `time.updated`, which is what lets the candidate walk anchor on a timestamp it
 * can re-validate. V2's `/api/session` takes an opaque server-minted token that
 * already carries its own query and enumerates by `time.created`. Neither can be
 * expressed in the other's terms, so the caller names which one it holds and the
 * client refuses a cursor its server cannot read rather than silently restarting
 * the walk at the newest session.
 */
export type OpenCodeExternalSessionListCursor =
  | Readonly<{ kind: 'updatedAtMs'; updatedAtMs: number }>
  | Readonly<{ kind: 'sourceToken'; token: string }>;

type OpenCodeMessagePage = Readonly<{ items: unknown[]; nextCursor: string | null }>;

export type OpenCodeExternalSessionClient = Readonly<{
  sessionList: (opts: Readonly<{
    limit?: number;
    search?: string;
    cursor?: OpenCodeExternalSessionListCursor;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{
    items: unknown[];
    nextCursor: string | null;
  }>>;
  sessionGet: (opts: Readonly<{ sessionId: string; signal?: AbortSignal }>) => Promise<unknown>;
  sessionMessagesGet: (opts: Readonly<{ sessionId: string; messageIds: Iterable<string>; signal?: AbortSignal }>) => AsyncIterable<Readonly<{ messageId: string; message: unknown }>>;
  sessionStatusList: (opts?: Readonly<{ signal?: AbortSignal }>) => Promise<Record<string, { type?: string }>>;
  sessionMessagesList: (opts: Readonly<{
    sessionId: string;
    limit?: number;
    before?: string;
    signal?: AbortSignal;
  }>) => Promise<OpenCodeMessagePage>;
  sessionMessageFirstPages: (opts: Readonly<{ sessionIds: Iterable<string>; signal?: AbortSignal }>) => AsyncIterable<Readonly<{ sessionId: string; page: OpenCodeMessagePage }>>;
  dispose: () => Promise<void>;
}>;

type OpenCodeFetch = OpenCodeNativeFetch;

const OPENCODE_SOURCE_FIELD_MAX_LENGTH = 10_000;
type OpenCodeNormalizedSourceFieldResult =
  | Readonly<{ ok: true; value: string | null }>
  | Readonly<{ ok: false; error: string }>;

/**
 * The user's own server address, checked here — where the value is accepted —
 * against the same rule the daemon dials it with, so a source a user can save
 * is a source the daemon can attach to. Each rejection names what is wrong;
 * without that, the first thing the user sees is a
 * `plugin_managed_server_endpoint_denied` from inside the process supervisor.
 */
const OPENCODE_SOURCE_BASE_URL_ERRORS: Readonly<Record<ManagedServiceEndpointUrlRejection, string>> = {
  malformed: 'source baseUrl must be an absolute URL, for example http://192.168.1.50:4096',
  scheme: 'source baseUrl must be an http or https URL',
  embeddedCredentials:
    'source baseUrl must not embed a username or password; put the server password in the OpenCode server password setting',
  host: 'source baseUrl must name a host',
  queryOrFragment: 'source baseUrl must not carry a query or fragment',
  port: 'source baseUrl port must be between 1 and 65535',
};

function readExternalSessionsUrl(
  raw: string,
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false; error: string }> {
  const read = readManagedServiceEndpointUrl(raw, {
    hostPolicy: 'userDeclaredAttach',
    // A saved value may carry a path, query or fragment; they are dropped
    // below rather than treated as a reason to refuse the address.
    allowSearch: true,
    allowHash: true,
  });
  if (!read.ok) {
    return { ok: false, error: OPENCODE_SOURCE_BASE_URL_ERRORS[read.rejection] };
  }
  const url = new URL(read.endpoint.baseUrl);
  url.hash = '';
  url.search = '';
  return { ok: true, value: url.toString().replace(/\/+$/, '') };
}

function sourceValidationError(error: string): OpenCodeExternalSessionSourceValidationResult {
  return { ok: false, error };
}

function sourceFieldValidationError(error: string): OpenCodeNormalizedSourceFieldResult {
  return { ok: false, error };
}

function normalizeOptionalSourceField(
  value: unknown,
  fieldName: 'baseUrl' | 'directory',
): OpenCodeNormalizedSourceFieldResult {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string') {
    return sourceFieldValidationError(`invalid source ${fieldName}`);
  }
  const normalized = value.trim();
  if (!normalized) {
    return { ok: true, value: null };
  }
  if (normalized.length > OPENCODE_SOURCE_FIELD_MAX_LENGTH) {
    return sourceFieldValidationError(`invalid source ${fieldName}`);
  }
  return { ok: true, value: normalized };
}

function buildPathAndQuery(path: string, query?: Record<string, string | undefined>): string {
  const url = new URL(path, 'http://opencode.invalid');
  for (const [key, value] of Object.entries(query ?? {})) {
    if (typeof value === 'string' && value.length > 0) {
      url.searchParams.set(key, value);
    }
  }
  return `${url.pathname}${url.search}`;
}

function readPositiveResponseByteBudget(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('OpenCode response byte budget must be a positive safe integer.');
  }
  return value;
}

function readUpdatedAtMsSessionListCursor(
  cursor: OpenCodeExternalSessionListCursor | undefined,
  dialect: OpenCodeServerDialect,
): string | undefined {
  if (cursor === undefined) return undefined;
  if (cursor.kind !== 'updatedAtMs') {
    throw new Error(`OpenCode ${dialect} servers cannot resume a ${cursor.kind} session cursor.`);
  }
  if (!Number.isSafeInteger(cursor.updatedAtMs) || cursor.updatedAtMs < 0) {
    throw new Error('OpenCode session cursor must be a non-negative safe integer.');
  }
  return String(cursor.updatedAtMs);
}

function readSourceTokenSessionListCursor(
  cursor: OpenCodeExternalSessionListCursor | undefined,
  dialect: OpenCodeServerDialect,
): string | undefined {
  if (cursor === undefined) return undefined;
  if (cursor.kind !== 'sourceToken') {
    throw new Error(`OpenCode ${dialect} servers cannot resume a ${cursor.kind} session cursor.`);
  }
  const token = readNonBlankOpaqueIdentifier(cursor.token);
  if (token === null) throw new Error('OpenCode session cursor token must not be empty.');
  return token;
}

export class OpenCodeExternalSessionResponseBudgetError extends Error {
  constructor(maxResponseBytes: number, readonly isSuccessfulResponse: boolean) {
    super(`OpenCode response body exceeds its ${maxResponseBytes}-byte operation budget`);
  }
}

async function readResponseText(
  response: Response,
  maxResponseBytes: number | undefined,
  signal?: AbortSignal,
): Promise<string> {
  if (!response.body) return '';

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    if (signal?.aborted) cancel();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (
        maxResponseBytes !== undefined
        && value.byteLength > maxResponseBytes - totalBytes
      ) {
        await reader.cancel().catch(() => undefined);
        throw new OpenCodeExternalSessionResponseBudgetError(maxResponseBytes, response.ok);
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export class OpenCodeExternalSessionHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function fetchJsonResponse<T>(
  url: string,
  fetchFn: OpenCodeFetch,
  maxResponseBytes: number | undefined,
  signal?: AbortSignal,
): Promise<Readonly<{ value: T; response: Response }>> {
  const { response } = await openResponse(url, fetchFn, signal);
  return await decodeJsonResponse<T>(url, response, maxResponseBytes, signal);
}

async function openResponse(url: string, fetchFn: OpenCodeFetch, signal?: AbortSignal) {
  const response = await fetchFn(url, {
    method: 'GET',
    ...(signal ? { signal } : {}),
  });
  return { url, response };
}

async function decodeJsonResponse<T>(
  url: string,
  response: Response,
  maxResponseBytes: number | undefined,
  signal?: AbortSignal,
): Promise<Readonly<{ value: T; response: Response }>> {
  if (!response.ok) {
    await readResponseText(response, maxResponseBytes, signal);
    throw new OpenCodeExternalSessionHttpError(response.status, `OpenCode HTTP GET ${url} failed: ${response.status} ${response.statusText}`);
  }
  return {
    value: JSON.parse(await readResponseText(response, maxResponseBytes, signal)) as T,
    response,
  };
}

async function fetchJson<T>(
  url: string,
  fetchFn: OpenCodeFetch,
  maxResponseBytes: number | undefined,
  signal?: AbortSignal,
): Promise<T> {
  return (await fetchJsonResponse<T>(url, fetchFn, maxResponseBytes, signal)).value;
}

async function* readWithLookahead<T>(input: Iterable<T>, open: (item: T) => ReturnType<typeof openResponse>) {
  const items = input[Symbol.iterator]();
  const startNext = () => {
    const next = items.next();
    if (next.done) return null;
    const openNext = async () => {
      try { return { ok: true as const, item: next.value, ...await open(next.value) }; }
      catch (error) { return { ok: false as const, error }; }
    };
    return openNext();
  };
  // Start the next independent request while the consumer reads the current
  // body. The next body stays on the transport's stream until it is needed.
  let pending = startNext();
  try {
    while (pending) {
      const current = pending;
      pending = startNext();
      const result = await current;
      if (!result.ok) throw result.error;
      yield result;
    }
  } finally {
    void pending?.then(result => result.ok ? result.response.body?.cancel() : undefined).catch(() => undefined);
  }
}

export function parseOpenCodeSessionStatusMap(
  raw: unknown,
): Record<string, { type?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('OpenCode /session/status returned an invalid status map');
  }

  const entries: Array<[string, { type?: string }]> = [];
  for (const [sessionId, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('OpenCode /session/status returned an invalid status map');
    }
    const type = (value as Readonly<Record<string, unknown>>).type;
    if (type !== undefined && typeof type !== 'string') {
      throw new Error('OpenCode /session/status returned an invalid status map');
    }
    entries.push([sessionId, value as { type?: string }]);
  }
  return Object.fromEntries(entries);
}

function parseOpenCodeArrayResponse(raw: unknown, endpoint: string): unknown[] {
  if (!Array.isArray(raw)) {
    throw new Error(`OpenCode ${endpoint} returned an invalid array response`);
  }
  return raw;
}

export function validateOpenCodeExternalSessionsSource(params: Readonly<{
  source: OpenCodeExternalSessionSource;
  env?: Readonly<Record<string, string | undefined>>;
  baseUrlAuthority?: 'configured' | 'canonical';
}>): OpenCodeExternalSessionSourceValidationResult {
  const { source } = params;
  if (source.kind !== 'opencodeServer') return sourceValidationError('provider/source mismatch');

  const managedEndpoint = Reflect.get(source, 'managedEndpoint');
  if (managedEndpoint !== undefined && managedEndpoint !== true) {
    return sourceValidationError('invalid source managedEndpoint');
  }

  const requestedBaseUrlField = normalizeOptionalSourceField(source.baseUrl, 'baseUrl');
  if (!requestedBaseUrlField.ok) {
    return requestedBaseUrlField;
  }
  const directoryField = normalizeOptionalSourceField(source.directory, 'directory');
  if (!directoryField.ok) {
    return directoryField;
  }

  const requestedBaseUrlRaw = requestedBaseUrlField.value;
  let requestedBaseUrl: string | null = null;
  if (requestedBaseUrlRaw) {
    const read = readExternalSessionsUrl(requestedBaseUrlRaw);
    if (!read.ok) return sourceValidationError(read.error);
    requestedBaseUrl = read.value;
  }

  if (requestedBaseUrl && managedEndpoint === true) {
    return sourceValidationError('source cannot combine baseUrl with managedEndpoint');
  }

  return {
    ok: true,
    source: {
      kind: 'opencodeServer',
      ...(requestedBaseUrl ? { baseUrl: requestedBaseUrl } : { managedEndpoint: true }),
      ...(directoryField.value ? { directory: directoryField.value } : {}),
    },
  };
}

function resolveDirectory(source: OpenCodeExternalSessionSource): string {
  if (source.kind !== 'opencodeServer') return '';
  return typeof source.directory === 'string' && source.directory.trim().length > 0
    ? source.directory.trim()
    : '';
}

/**
 * Every read goes through the host's managed-service endpoint, for a spawned
 * server and an attached one alike. The client deliberately owns no transport
 * and no address: the managed service holds the endpoint, and the host applies
 * whichever credential authenticates it, so "connect to an OpenCode server" has
 * exactly one implementation instead of one per surface.
 *
 * `dialect` is which OpenCode generation is on the other end, decided once per
 * call by `resolveOpenCodeExternalSessionsDialect` from the executable the host
 * resolves for a browse-owned server. It is required and never re-derived here:
 * a client that guessed would give the browse surface a second opinion about the
 * server whose readiness route was already chosen from that same fact.
 *
 * V2 route and envelope details are read from the pinned comparator
 * (`comparators/opencode` at `10765ff2a9da8c3b88e4de873aa383a49c318912`) and
 * mapped by the one V2 wire owner, `openCodeV2Wire.ts` — the reads below choose
 * a route, never a second message or session vocabulary.
 */
export async function createOpenCodeExternalSessionClient(params: Readonly<{
  source: OpenCodeExternalSessionSource;
  dialect: OpenCodeServerDialect;
  env?: Readonly<Record<string, string | undefined>>;
  managedEndpointRead?: AgentExternalSessionsManagedEndpointRead;
  baseUrlAuthority?: 'configured' | 'canonical';
  maxResponseBytes?: number;
}>): Promise<OpenCodeExternalSessionClient> {
  const validated = validateOpenCodeExternalSessionsSource({
    source: params.source,
    env: params.env ?? process.env,
    ...(params.baseUrlAuthority ? { baseUrlAuthority: params.baseUrlAuthority } : {}),
  });
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const managedEndpointRead = params.managedEndpointRead;
  const fetchFn: OpenCodeFetch = managedEndpointRead
    ? createManagedEndpointFetch(managedEndpointRead)
    : async () => {
      throw new Error(
        'OpenCode managed external-session client requires an invocation-bound managedEndpointRead.',
      );
    };
  const buildRequestTarget = buildPathAndQuery;
  const directory = resolveDirectory(validated.source);
  const directoryQuery = directory ? { directory } : {};
  const maxResponseBytes = readPositiveResponseByteBudget(params.maxResponseBytes);
  const v2 = params.dialect === 'v2';
  const identitySegment = (raw: string) => {
    const id = readNonBlankOpaqueIdentifier(raw);
    if (!id || id === '.' || id === '..') throw new Error('Invalid OpenCode identity');
    return encodeURIComponent(id);
  };
  const sessionPath = (sessionId: string) => `${v2 ? '/api/session' : '/session'}/${identitySegment(sessionId)}`;
  // V2 resolves location from the stored session row; V1 uses the admitted directory.
  const sessionQuery = v2 ? undefined : directoryQuery;
  const sessionGet: OpenCodeExternalSessionClient['sessionGet'] = async ({ sessionId, signal }) => {
    const value = await fetchJson<unknown>(buildRequestTarget(sessionPath(sessionId), sessionQuery), fetchFn, maxResponseBytes, signal);
    return v2 ? normalizeOpenCodeV2SessionInfo(readOpenCodeV2Data(value)) : value;
  };
  const sessionMessagesGet: OpenCodeExternalSessionClient['sessionMessagesGet'] = async function* ({ sessionId, messageIds, signal }) {
    const responses = readWithLookahead(messageIds, messageId => openResponse(
      buildRequestTarget(`${sessionPath(sessionId)}/message/${identitySegment(messageId)}`, sessionQuery), fetchFn, signal,
    ));
    for await (const { item: messageId, url, response } of responses) {
      const { value } = await decodeJsonResponse<unknown>(url, response, maxResponseBytes, signal);
      yield { messageId, message: v2
        ? normalizeOpenCodeV2Message({ raw: readOpenCodeV2Data(value), sessionId, precedingUserMessageId: null }) : value };
    }
  };
  const openMessagePage = ({ sessionId, limit, before, signal }: Parameters<OpenCodeExternalSessionClient['sessionMessagesList']>[0]) => openResponse(
    buildRequestTarget(`${sessionPath(sessionId)}/message`, {
      ...sessionQuery,
      ...(limit === undefined ? {} : { limit: String(Math.max(1, Math.trunc(limit))) }),
      // The opaque V2 cursor carries its own order, so only send the cursor.
      ...(before ? { [v2 ? 'cursor' : 'before']: before } : {}),
    }), fetchFn, signal,
  );
  const readMessagePage = async (
    { url, response }: Awaited<ReturnType<typeof openMessagePage>>, sessionId: string, signal?: AbortSignal,
  ): Promise<OpenCodeMessagePage> => {
    const { value } = await decodeJsonResponse<unknown>(url, response, maxResponseBytes, signal);
    if (v2) {
      const page = readOpenCodeV2MessagePage(value);
      // Native V2 pages are newest-first. The transcript readers normalize
      // each page chronologically to anchor messages to preceding user turns.
      return {
        items: [...normalizeOpenCodeV2Messages([...page.messages].reverse(), sessionId)],
        nextCursor: page.nextCursor,
      };
    }
    return {
      items: parseOpenCodeArrayResponse(value, '/session/:id/message'),
      nextCursor: response.headers.get('x-next-cursor'),
    };
  };
  const sessionMessagesList: OpenCodeExternalSessionClient['sessionMessagesList'] = async opts =>
    await readMessagePage(await openMessagePage(opts), opts.sessionId, opts.signal);
  const sessionMessageFirstPages: OpenCodeExternalSessionClient['sessionMessageFirstPages'] = async function* ({ sessionIds, signal }) {
    for await (const { item: sessionId, ...response } of readWithLookahead(sessionIds, id => openMessagePage({ sessionId: id, signal }))) {
      yield { sessionId, page: await readMessagePage(response, sessionId, signal) };
    }
  };
  const sessionStatusList: OpenCodeExternalSessionClient['sessionStatusList'] = async (opts) => {
    const raw = await fetchJson<unknown>(
      v2 ? buildRequestTarget('/api/session/active') : buildRequestTarget('/session/status', directoryQuery),
      fetchFn,
      maxResponseBytes,
      opts?.signal,
    );
    return v2 ? readOpenCodeV2ActiveSessionStatusMap(raw) : parseOpenCodeSessionStatusMap(raw);
  };
  if (v2) {
    return {
      sessionGet,
      sessionMessagesGet,
      sessionList: async ({ limit, search, cursor, signal }) => {
        const sourceToken = readSourceTokenSessionListCursor(cursor, params.dialect);
        // A continuation sends the token alone: it already carries the search,
        // the location scope and the order it was minted with, and the server
        // reads the query from it rather than from the request.
        const page = readOpenCodeV2SessionListPage(await fetchJson<unknown>(
          buildRequestTarget('/api/session', sourceToken === undefined
            ? {
              ...directoryQuery,
              ...(limit === undefined ? {} : { limit: String(Math.max(1, Math.trunc(limit))) }),
              ...(search ? { search } : {}),
            }
            : {
              ...(limit === undefined ? {} : { limit: String(Math.max(1, Math.trunc(limit))) }),
              cursor: sourceToken,
            }),
          fetchFn,
          maxResponseBytes,
          signal,
        ));
        return {
          items: page.sessions.map(normalizeOpenCodeV2SessionInfo),
          nextCursor: page.nextCursor,
        };
      },
      sessionStatusList,
      sessionMessagesList,
      sessionMessageFirstPages,
      dispose: async () => {},
    };
  }

  return {
    sessionGet,
    sessionMessagesGet,
    sessionList: async ({ limit, search, cursor, signal }) => {
      const sessionCursor = readUpdatedAtMsSessionListCursor(cursor, params.dialect);
      const result = await fetchJsonResponse<unknown>(buildRequestTarget('/experimental/session', {
        ...directoryQuery,
        ...(limit === undefined ? {} : { limit: String(Math.max(1, Math.trunc(limit))) }),
        ...(search ? { search } : {}),
        ...(sessionCursor !== undefined ? { cursor: sessionCursor } : {}),
      }), fetchFn, maxResponseBytes, signal);
      return {
        items: parseOpenCodeArrayResponse(result.value, '/experimental/session'),
        nextCursor: result.response.headers.get('x-next-cursor'),
      };
    },
    sessionStatusList,
    sessionMessagesList,
    sessionMessageFirstPages,
    dispose: async () => {},
  };
}
