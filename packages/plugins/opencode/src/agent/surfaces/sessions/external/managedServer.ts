import { toManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';
import { createHash } from 'node:crypto';

import {
  readManagedServiceEndpointUrl,
  type ManagedServiceSpec,
} from '@happier-dev/plugin-sdk/managed-services';
import type {
  AgentExternalSessionsManagedEndpointServiceRequest,
  AgentExternalSessionsManagedEndpointRead,
} from '@happier-dev/plugin-sdk/sessions/external';

import { buildOpenCodeManagedServerAttachSpec } from '../../../runtime/server/attachSpec.js';
import { buildOpenCodeManagedServerSpawnSpec } from '../../../runtime/server/spawnSpec.js';
import {
  readsOpenCodeHealthyMarker,
  readsOpenCodeV2ServerInfo,
  type OpenCodeServerDialect,
} from '../../../runtime/server/dialect.js';
import {
  resolveOpenCodeManagedServerDialect,
} from '../../../runtime/server/managedServerDialect.js';
import {
  projectOpenCodeExternalSessionSource,
  type OpenCodeExternalSessionSource,
} from './client.js';
import { OPEN_CODE_SYSTEM_TOOL_ID, type OpenCodeSystemToolId } from '../../../systemTool.js';

export const OPENCODE_EXTERNAL_SESSIONS_SERVICE_ID = 'opencode-external-sessions-server';

/**
 * A generation-scoped browse surface can see several configured servers at
 * once, and the managed-services owner keys one supervised service per service
 * id. A stable per-origin suffix keeps two attached servers from colliding on
 * one entry without inventing a registry to track them.
 */
function attachServiceId(baseUrl: string): string {
  const digest = createHash('sha256').update(baseUrl).digest('hex').slice(0, 32);
  return `${OPENCODE_EXTERNAL_SESSIONS_SERVICE_ID}/attach/${digest}`;
}

/**
 * The shared endpoint owner admits only HTTPS remote endpoints and HTTP
 * loopback. OpenCode keeps the admitted request base path, but drops query and
 * fragment before either the managed-service identity or the request path can
 * observe them.
 */
function normalizeAttachBaseUrl(value: string): string | null {
  const read = readManagedServiceEndpointUrl(value, {
    hostPolicy: 'userDeclaredAttach',
    allowSearch: true,
    allowHash: true,
  });
  if (!read.ok) return null;
  const url = new URL(read.endpoint.baseUrl);
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/u, '');
}

/**
 * Whether this source asks Happier to own the process that serves its reads.
 *
 * One test for that question, shared by the service declaration below and the
 * request-dialect resolver, so "Happier spawned this server" cannot be answered
 * one way when the readiness route is chosen and another way when the reads are
 * routed.
 */
function readOwnedBrowseServer(
  source: OpenCodeExternalSessionSource,
): Readonly<{ owned: true; directory: string | null }> | Readonly<{ owned: false }> {
  const baseUrl = typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '';
  if (baseUrl || source.managedEndpoint !== true) return { owned: false };
  const directory = typeof source.directory === 'string' ? source.directory.trim() : '';
  return { owned: true, directory: directory || null };
}

/**
 * Declares the OpenCode server that serves External Sessions reads.
 *
 * Both shapes are managed services, which is the point: browse and Session
 * runtime reach an OpenCode server through one owner, one credential
 * mechanism and one transport, whether Happier owns the process or the user
 * does.
 *
 * - No configured base URL — Happier spawns a data-root-scoped server and
 *   mints its own credential. The shared spawn specification uses the
 *   resolved executable to select the generation and order the V2 readiness probes.
 * - A configured base URL — the user's own process; Happier attaches to it and
 *   the host applies the password the user recorded, if any. With no trustworthy
 *   local executable fact, readiness uses authenticated shaped responses from
 *   the server itself: released V2 `/api/info` first, then retained V1
 *   `/global/health`, within one managed-service deadline.
 */
export async function resolveOpenCodeExternalSessionsManagedService(
  request: AgentExternalSessionsManagedEndpointServiceRequest,
): Promise<ManagedServiceSpec | null> {
  const declaration = await resolveOpenCodeSessionReadService(request);
  return declaration?.spec ?? null;
}

export async function resolveOpenCodeSessionReadService(
  request: AgentExternalSessionsManagedEndpointServiceRequest & Readonly<{
    systemToolId?: OpenCodeSystemToolId;
    resolvedDialect?: Awaited<ReturnType<typeof resolveOpenCodeManagedServerDialect>>;
  }>,
): Promise<Readonly<{ spec: ManagedServiceSpec; ownedDialect?: OpenCodeServerDialect }> | null> {
  const source = projectOpenCodeExternalSessionSource(request.source);
  if (!source) return null;
  const baseUrl = typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '';
  if (baseUrl) {
    const normalizedBaseUrl = normalizeAttachBaseUrl(baseUrl);
    if (!normalizedBaseUrl) return null;
    return { spec: buildOpenCodeManagedServerAttachSpec({
      id: attachServiceId(normalizedBaseUrl),
      baseUrl: normalizedBaseUrl,
      requestedDialect: 'auto',
      autoReadiness: 'managedService',
    }) };
  }
  const owned = readOwnedBrowseServer(source);
  if (!owned.owned) return null;
  const systemToolId = request.systemToolId ?? OPEN_CODE_SYSTEM_TOOL_ID;
  const resolution = request.resolvedDialect ?? await resolveOpenCodeManagedServerDialect({
    exec: request.exec,
    systemToolId,
    requireKnownGeneration: request.systemToolId !== undefined,
    ...(owned.directory ? { cwd: owned.directory } : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  });
  const spec = buildOpenCodeManagedServerSpawnSpec({
    id: OPENCODE_EXTERNAL_SESSIONS_SERVICE_ID,
    systemToolId,
    dialect: resolution.dialect,
    healthPath: resolution.healthPath,
    additionalEnv: {
      // A read-only browse surface must never prune the user's OpenCode
      // corpus, and `opencode serve` prunes on start by default.
      OPENCODE_DISABLE_PRUNE: '1',
    },
  });
  return { spec, ownedDialect: resolution.dialect };
}

/**
 * Which OpenCode surface the External Sessions reads for this source must speak.
 *
 * The managed endpoint reader identifies the server through authenticated,
 * shaped responses: released V2 exposes `/api/info`, while V1 exposes
 * `/global/health`. A generic successful response is deliberately insufficient
 * because an unrelated route may answer with HTML or another contract.
 */
export async function resolveOpenCodeExternalSessionsDialect(params: Readonly<{
  source: OpenCodeExternalSessionSource;
  managedEndpointRead: AgentExternalSessionsManagedEndpointRead;
  signal?: AbortSignal;
}>): Promise<OpenCodeServerDialect> {
  let failure: unknown;
  const read = async (pathAndQuery: string): Promise<boolean> => {
    try {
      const response = await params.managedEndpointRead({
        pathAndQuery,
        ...(params.signal ? { signal: params.signal } : {}),
      });
      if (!response.ok) return false;
      const body = await toManagedServiceResponse(response).json().catch(() => null);
      return pathAndQuery === '/api/info'
        ? readsOpenCodeV2ServerInfo(body)
        : readsOpenCodeHealthyMarker(body);
    } catch (error) {
      failure ??= error;
      return false;
    }
  };
  if (await read('/api/info')) return 'v2';
  if (await read('/global/health')) return 'v1';
  throw failure ?? new Error('OpenCode managed endpoint answered neither /api/info nor /global/health');
}
