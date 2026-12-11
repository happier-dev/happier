import { createHash } from "node:crypto";
import axios from "@/api/client/credentialAxios";
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from "@/api/clientCompatibility/cliClientCompatibility";
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus } from "@/api/client/httpStatusError";
import { resolveServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";
import { configuration } from "@/configuration";
import type { CliServerFeaturesSnapshot } from "@/features/serverFeaturesClient";
import { fetchSessionByIdCompat, type RawSessionRecord } from "./sessionsHttp";

export type SessionStatusRecord = Readonly<{
  id: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  active: boolean;
  activeAt: number;
  archivedAt: number | null;
  thinking: boolean;
  thinkingAt: number;
  encryptionMode: "e2ee" | "plain";
  dataEncryptionKey: string | null;
  metadataVersion: number;
  agentStateVersion: number;
  latestTurnId: string | null;
  latestTurnStatus: string | null;
  pendingCount: number;
  pendingBlockedCount: number;
  pendingVersion: number;
}>;

type ConditionalStatusEntry = Readonly<{
  etag: string;
  session: SessionStatusRecord;
}>;

const conditionalStatusCache = new Map<string, ConditionalStatusEntry>();

export function resetSessionStatusHttpCacheForTests(): void {
  conditionalStatusCache.clear();
}

function resolveStatusCacheKey(serverUrl: string, token: string, sessionId: string): string {
  const tokenDigest = createHash("sha256").update(token).digest("hex");
  return `${serverUrl}|${tokenDigest}|${sessionId}`;
}

function readResponseHeaderString(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  const record = headers as Record<string, unknown>;
  const direct = record[name] ?? record[name.toLowerCase()];
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim();
  if (Array.isArray(direct) && typeof direct[0] === "string" && direct[0].trim().length > 0) return direct[0].trim();
  return null;
}

function parseSessionStatusRecord(raw: unknown, expectedSessionId: string): SessionStatusRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const session = (raw as { session?: unknown }).session;
  if (!session || typeof session !== "object" || Array.isArray(session)) return null;
  const rec = session as Record<string, unknown>;
  if (rec.id !== expectedSessionId || typeof rec.active !== "boolean") return null;
  const encryptionMode = rec.encryptionMode === "plain" ? "plain" : "e2ee";
  const dataEncryptionKey = typeof rec.dataEncryptionKey === "string" ? rec.dataEncryptionKey : null;
  return {
    id: rec.id,
    seq: typeof rec.seq === "number" ? rec.seq : 0,
    createdAt: typeof rec.createdAt === "number" ? rec.createdAt : 0,
    updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : 0,
    active: rec.active,
    activeAt: typeof rec.activeAt === "number" ? rec.activeAt : 0,
    archivedAt: typeof rec.archivedAt === "number" ? rec.archivedAt : null,
    thinking: rec.thinking === true,
    thinkingAt: typeof rec.thinkingAt === "number" ? rec.thinkingAt : 0,
    encryptionMode,
    dataEncryptionKey,
    metadataVersion: typeof rec.metadataVersion === "number" ? rec.metadataVersion : 0,
    agentStateVersion: typeof rec.agentStateVersion === "number" ? rec.agentStateVersion : 0,
    latestTurnId: typeof rec.latestTurnId === "string" ? rec.latestTurnId : null,
    latestTurnStatus: typeof rec.latestTurnStatus === "string" ? rec.latestTurnStatus : null,
    pendingCount: typeof rec.pendingCount === "number" ? rec.pendingCount : 0,
    pendingBlockedCount: typeof rec.pendingBlockedCount === "number" ? rec.pendingBlockedCount : 0,
    pendingVersion: typeof rec.pendingVersion === "number" ? rec.pendingVersion : 0,
  };
}

function projectRawSessionToStatusRecord(raw: RawSessionRecord): SessionStatusRecord {
  return {
    id: raw.id,
    seq: typeof raw.seq === "number" ? raw.seq : 0,
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
    active: raw.active === true,
    activeAt: typeof raw.activeAt === "number" ? raw.activeAt : 0,
    archivedAt: typeof raw.archivedAt === "number" ? raw.archivedAt : null,
    thinking: raw.thinking === true,
    thinkingAt: typeof raw.thinkingAt === "number" ? raw.thinkingAt : 0,
    encryptionMode: raw.encryptionMode === "plain" ? "plain" : "e2ee",
    dataEncryptionKey: typeof raw.dataEncryptionKey === "string" ? raw.dataEncryptionKey : null,
    metadataVersion: typeof raw.metadataVersion === "number" ? raw.metadataVersion : 0,
    agentStateVersion: typeof raw.agentStateVersion === "number" ? raw.agentStateVersion : 0,
    latestTurnId: typeof raw.latestTurnId === "string" ? raw.latestTurnId : null,
    latestTurnStatus: typeof raw.latestTurnStatus === "string" ? raw.latestTurnStatus : null,
    pendingCount: typeof raw.pendingCount === "number" ? raw.pendingCount : 0,
    pendingBlockedCount: typeof raw.pendingBlockedCount === "number" ? raw.pendingBlockedCount : 0,
    pendingVersion: typeof raw.pendingVersion === "number" ? raw.pendingVersion : 0,
  };
}

/**
 * Fetches the lightweight status/envelope projection of a Session (`GET /v2/sessions/:id?projection=status`),
 * avoiding heavy metadata/agentState/turn blobs while consuming strong ETag/304 responses.
 * Transparently falls back to `fetchSessionByIdCompat` when an older server does not recognize `?projection=status`.
 */
export async function fetchSessionStatusById(params: Readonly<{
  token: string;
  sessionId: string;
  serverUrl?: string;
  signal?: AbortSignal;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: "GET"; path: string }>) => Readonly<Record<string, string>> | null;
}>): Promise<SessionStatusRecord | null> {
  params.signal?.throwIfAborted();
  const serverUrl = (params.serverUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, "");
  const path = `/v2/sessions/${encodeURIComponent(params.sessionId)}?projection=status`;
  const authHeaders = params.resolveAuthorizationHeaders
    ? params.resolveAuthorizationHeaders({ method: "GET", path })
    : { Authorization: `Bearer ${params.token}` };

  // If a signed external-action authorizer refuses the `?projection=status` query path,
  // fall back to the existing unsigned/signed compatibility path rather than breaking admission.
  if (!authHeaders) {
    const fallback = await fetchSessionByIdCompat({
      reason: "session-control",
      token: params.token,
      sessionId: params.sessionId,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
    return fallback ? projectRawSessionToStatusRecord(fallback) : null;
  }

  const cacheable = !params.resolveAuthorizationHeaders;
  const cacheKey = cacheable ? resolveStatusCacheKey(serverUrl, params.token, params.sessionId) : null;
  const cached = cacheKey ? conditionalStatusCache.get(cacheKey) : undefined;

  const response = await axios.get(`${serverUrl}${path}`, {
    headers: {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      ...authHeaders,
      ...(cached ? { "If-None-Match": cached.etag } : {}),
    },
    timeout: configuration.sessionControlHttpTimeoutMs,
    ...(params.signal ? { signal: params.signal } : {}),
    validateStatus: () => true,
  });

  if (response.status === 304 && cached) {
    return cached.session;
  }
  if (response.status === 404) {
    if (cacheKey) conditionalStatusCache.delete(cacheKey);
    return null;
  }
  if (isAuthenticationStatus(response.status)) {
    if (cacheKey) conditionalStatusCache.delete(cacheKey);
    throw createAuthenticationHttpStatusError(
      response.status,
      `Authentication failed while fetching session status (${response.status})`,
      response.data,
    );
  }
  if (response.status === 400) {
    // Older servers that do not recognize `?projection=status` return 400 validation error.
    const fallback = await fetchSessionByIdCompat({
      reason: "session-control",
      token: params.token,
      sessionId: params.sessionId,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
    return fallback ? projectRawSessionToStatusRecord(fallback) : null;
  }
  if (response.status !== 200) {
    throw createHttpStatusError(response.status, `Failed to fetch session status (${response.status})`);
  }

  const parsed = parseSessionStatusRecord(response.data, params.sessionId);
  if (!parsed) {
    const fallback = await fetchSessionByIdCompat({
      reason: "session-control",
      token: params.token,
      sessionId: params.sessionId,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
    return fallback ? projectRawSessionToStatusRecord(fallback) : null;
  }

  if (cacheKey) {
    const etag = readResponseHeaderString(response.headers, "etag");
    if (etag) {
      conditionalStatusCache.set(cacheKey, { etag, session: parsed });
    } else {
      conditionalStatusCache.delete(cacheKey);
    }
  }
  return parsed;
}
