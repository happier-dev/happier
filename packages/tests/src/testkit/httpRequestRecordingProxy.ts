import type { Duplex } from 'node:stream';
import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, type Socket } from 'node:net';
import { Transform } from 'node:stream';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { ManagedMachineBootstrapApprovalPromptV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { ProjectSetupConsentFailureDetailsV1Schema } from '@happier-dev/protocol/actions/projectSetupConsentFailure';
import { MachineSessionTerminalAuthorityV1Schema } from '@happier-dev/protocol/sessions/control/machineSessionTerminalV1';
import { SessionInputMachineTargetV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_VERIFY_HTTP_PATH_TEMPLATE_V1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionResponseEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1 } from '@happier-dev/protocol/server/http/connectionLifetimeV1';

export const RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES = 256 * 1024;

export type RecordedHttpProxyRequest = Readonly<{
  id: number;
  method: string;
  path: string;
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** Loopback source port of the caller's connection; lets a test attribute the request to its process. */
  clientPort: number | null;
  startedAtMs: number;
  endedAtMs: number | null;
  statusCode: number | null;
  upgraded: boolean;
  error: string | null;
  /** Encoded upstream HTTP body bytes, excluding HTTP headers and framing. */
  responseBodyWireBytes: number;
  responseContentEncoding: string | null;
  /** Raw upstream upgrade traffic, including the initial upgrade handshake. */
  upgradedResponseWireBytes: number;
  body: Readonly<{
    text: string;
    byteLength: number;
    truncated: boolean;
    complete: boolean;
  }> | null;
  /** Decoded upstream response text; byteLength counts encoded bytes. Capture is opt-in. */
  responseBody: Readonly<{
    text: string;
    byteLength: number;
    truncated: boolean;
    complete: boolean;
  }> | null;
}>;

export type HttpRequestRecordingProxy = Readonly<{
  baseUrl: string;
  entries: () => readonly RecordedHttpProxyRequest[];
  clear: () => void;
  /** Messages upgraded (WebSocket) connections delivered to their callers so far; needs `captureUpgradedMessages`. */
  upgradedMessages: () => readonly string[];
  count: (predicate?: (request: RecordedHttpProxyRequest) => boolean) => number;
  maxConcurrent: (predicate?: (request: RecordedHttpProxyRequest) => boolean) => number;
  /** Cut every open connection, as a network drop does; callers may connect again at once. */
  dropConnections: () => void;
  stop: () => Promise<void>;
}>;

type MutableRecordedHttpProxyRequest = {
  id: number;
  method: string;
  path: string;
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  clientPort: number | null;
  startedAtMs: number;
  endedAtMs: number | null;
  statusCode: number | null;
  upgraded: boolean;
  error: string | null;
  responseBodyWireBytes: number;
  responseContentEncoding: string | null;
  upgradedResponseWireBytes: number;
  body: {
    text: string;
    byteLength: number;
    truncated: boolean;
    complete: boolean;
  } | null;
  responseBody: {
    text: string;
    byteLength: number;
    truncated: boolean;
    complete: boolean;
  } | null;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeDelayMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.trunc(value), 60_000);
}

function cloneHeaders(headers: IncomingMessage['headers']): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key.toLowerCase()] = Array.isArray(value) ? [...value] : value;
  }
  return out;
}

function headerLinesFromRawHeaders(rawHeaders: readonly string[]): string {
  let out = '';
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const key = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (!key || value === undefined) continue;
    out += `${key}: ${value}\r\n`;
  }
  return out;
}

// These are the wire locations the simulation preserves without adding fields.
const newerHomeExclusions = {
  fields: {
    auth: 'authentication negotiation',
    oauth: 'sign-in configuration',
    providerBroker: 'credential acquisition',
    signInService: 'sign-in configuration',
    accountDirectory: 'Account identity',
    homeConnectionDescriptor: 'Home identity',
    serverIdentity: 'Home identity',
    serverRelease: 'Home release identity',
    encryptionCurrentness: 'exact Account encryption facts',
    accountStoredContentCompatibility: 'Account encryption negotiation',
    encryption: 'encryption and key facts',
    encryptionMode: 'Account encryption authority',
    keyBasis: 'machine key authority',
    installation: 'signed machine binding',
    installationBinding: 'signed machine binding',
    machineInstallationBinding: 'signed machine binding',
    machineContentKeyBinding: 'signed machine content key',
    runnerContentKeyBinding: 'signed runner content key',
    sessionAccessWitness: 'proof of Session access',
    sessionAccessProbe: 'proof of Session access',
    pendingActivationAuthorization: 'authorization of pending activation',
    requesterBootstrap: 'private Pending startup custody',
    publisherPrecondition: 'exact Session publisher authority',
    setupReview: 'project consent review',
    approvalProfile: 'reviewed approval profile',
    accountErasure: 'reviewed deletion',
    browserForm: 'reviewed browser form',
    requests: 'Run permission request identities',
    attestedContext: 'signed Session context',
    ownerMetadata: 'stored owner metadata passed through by Home',
    metadata: 'stored Session metadata passed through by Home',
    agentState: 'stored Agent state passed through by Home',
    content: 'message, Account settings, and operation revision content',
    acceptedDelivery: 'accepted message delivery content',
    bindingsByServiceId: 'map keyed by connected service',
    sourceTruncations: 'map of truncation counts keyed by source',
    features: 'map keyed by feature namespace',
    values: 'map keyed by user or integration data',
    headers: 'map keyed by header name',
    env: 'map keyed by environment variable',
    environment: 'map keyed by environment variable',
    settings: 'Account settings document',
  },
  routes: [
    { pattern: new RegExp(`^${EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_VERIFY_HTTP_PATH_TEMPLATE_V1.replace(':actionId', '[^/?]+')}(?:[?]|$)`), reason: 'exact Action authorization verification' },
    { pattern: /^\/v\d+\/(?:auth|account-directory|account-sign-ins|identity|keys)(?:[/?]|$)/, reason: 'identity, sign-in or key exchange' },
    { pattern: /^\/v\d+\/account\/(?:encryption|recovery|keys|auth|sign-ins|identity|security|password)(?:[/?-]|$)/, reason: 'Account encryption, identity or sign-in' },
    { pattern: /^\/v\d+\/machines\/[^/?]+\/(?:keys|key-basis|content-key|installation|data-key-envelopes)(?:[/?-]|$)/, reason: 'machine identity or key exchange' },
    { pattern: /^\/v\d+\/sessions\/(?:[^/?]+\/)?data-key\/envelopes(?:[/?]|$)/, reason: 'Session data key exchange' },
  ],
  objects: [
    { matches: (record: Record<string, unknown>) => ExternalActionExecutionAuthorizationV1Schema.safeParse(record).success, reason: 'exact Action authorization and its restrictions' },
    { matches: (record: Record<string, unknown>) => ExternalActionResponseEnvelopeV2Schema.safeParse(record).success, reason: 'exact encrypted Action response envelope' },
    { matches: (record: Record<string, unknown>) => record.t === 'plain' || record.t === 'encrypted', reason: 'exact stored-content envelope' },
    { matches: (record: Record<string, unknown>) => MachineSessionTerminalAuthorityV1Schema.safeParse(record).success, reason: 'exact Session close authority' },
    { matches: (record: Record<string, unknown>) => SessionInputMachineTargetV1Schema.safeParse(record).success, reason: 'exact Pending requester and installation identity' },
    { matches: (record: Record<string, unknown>) => ManagedMachineBootstrapApprovalPromptV1Schema.safeParse(record).success, reason: 'reviewed machine approval prompt' },
    { matches: (record: Record<string, unknown>) => ProjectSetupConsentFailureDetailsV1Schema.safeParse(record).success, reason: 'reviewed project consent details' },
  ],
};

function rewriteNewerHomeJson(text: string, path = ''): string {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return text;
  }
  const projectRowAnswer = /^\/v1\/account\/project-rows(?:\/|$)/.test(path);
  const maintenancePolicy = path.split('?')[0] === '/v1/machines/maintenance/get'
    && payload !== null && typeof payload === 'object' && 'policy' in payload
    ? payload.policy
    : undefined;
  function addFields(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(addFields);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (newerHomeExclusions.objects.some(({ matches }) => matches(record))) return;
    for (const [key, child] of Object.entries(record)) {
      if (projectRowAnswer && (key === 'key' || key === 'authoringSession')) continue;
      if (value === maintenancePolicy && key === 'grants') continue;
      if (!Object.hasOwn(newerHomeExclusions.fields, key)) addFields(child);
    }
    record.zzNewField = true;
  }
  addFields(payload);
  return JSON.stringify(payload);
}

/** Surface schema paths from client logs without echoing response bodies or credentials. */
export function describeNewerHomeRefusals(log: string): string[] {
  const refusals = new Set<string>();
  const lines = log.replaceAll('\\"', '"').replaceAll('\\n', '\n').split('\n');
  for (const [index, line] of lines.entries()) {
    if (!/unrecognized_keys|invalid_union|invalid_value|invalid_type|invalid_enum_value|malformed (?:http |home )?(?:response|update)|invalid (?:http |home )?(?:response|update)|changes sync failed/i.test(line)) continue;
    const context = lines.slice(Math.max(index - 2, 0), index + 16).join('\n');
    const route = context.match(/(?:^|[\s"'(=]|https?:\/\/[^/\s"']+)(\/(?:v\d+|socket\.io)(?:\/[a-z\d_.-]+)*)(?=[?\s"'),]|$)/im)?.[1]
      ?.replace(/\/[a-z\d_-]{20,}(?=\/|$)/gi, '/{id}') ?? '(route absent from log)';
    const reader = Array.from(lines.slice(index, index + 32).join('\n').matchAll(
      /^\s*at\s+(?!.*\/node_modules\/).*?\b((?:apps|packages)\/[\w./-]+\.[cm]?[jt]sx?:\d+)(?::\d+)?/gm,
    ), frame => frame[1]).find(frame => frame && !frame.startsWith('packages/protocol/src/lazyZodSchema.ts:'));
    const paths = [...context.matchAll(/"path"\s*:\s*\[\s*((?:"[\w.-]+"|\d+|[\s,])*)\]/g)]
      .map(match => match[1]!.replaceAll('"', '').split(',').map(part => part.trim()).filter(Boolean).join('.') || '(root)');
    const code = line.match(/unrecognized_keys|invalid_union|invalid_value|invalid_type|invalid_enum_value/i)?.[0] ?? 'invalid Home response';
    refusals.add([
      route,
      code,
      paths.length ? [...new Set(paths)].join(', ') : '(schema path absent from log)',
      ...(reader ? [reader] : []),
    ].join(' — '));
  }
  return [...refusals];
}

function isSocketIoPath(path: string): boolean {
  const pathname = path.split('?', 1)[0];
  return path.startsWith('/socket.io/') || pathname === '/v1/updates/' || pathname === '/v1/updates';
}

function isNewerHomeRoute(path: string): boolean {
  return !newerHomeExclusions.routes.some(({ pattern }) => pattern.test(path));
}

function rewriteNewerHomeSocketPacket(packet: string, acknowledgementsOnly = false): string {
  if (acknowledgementsOnly && !packet.startsWith('43')) return packet;
  // Only application events and acknowledgements have JSON. Engine.IO and Socket.IO
  // open, connect, heartbeats, and binary packets carry transport state.
  const at = packet.indexOf('[', 2);
  if (!/^4[23]/.test(packet) || at === -1) return packet;
  const payload = packet.slice(at);
  // Relayed RPC traffic carries exact requests, admission proofs and continuations.
  if (packet.startsWith('42') && [SOCKET_RPC_EVENTS.REQUEST, SOCKET_RPC_EVENTS.CANCEL, SOCKET_RPC_EVENTS.CONTINUATION]
    .some(event => payload.startsWith(`[${JSON.stringify(event)}`))) return packet;
  return packet.slice(0, at) + rewriteNewerHomeJson(payload);
}

function readServerWebSocketFrame(bytes: Buffer) {
  if (bytes.length < 2) return null;
  const flags = bytes.readUInt8(0);
  let length = bytes.readUInt8(1) & 0x7f;
  const header = length === 126 ? 4 : length === 127 ? 10 : 2;
  if (bytes.length < header) return null;
  if (header === 4) length = bytes.readUInt16BE(2);
  if (header === 10) length = Number(bytes.readBigUInt64BE(2));
  if (bytes.length < header + length) return null;
  return { flags, payload: bytes.subarray(header, header + length), byteLength: header + length };
}

function encodeServerWebSocketText(text: string): Buffer {
  const payload = Buffer.from(text);
  const length = payload.length;
  const header = Buffer.alloc(length < 126 ? 2 : length <= 0xffff ? 4 : 10);
  header[0] = 0x81;
  if (header.length === 2) header[1] = length;
  if (header.length === 4) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  }
  if (header.length === 10) {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function createNewerHomeSocketRewriter(rewritePacket: (packet: string) => string) {
  let waitingForHandshake = true;
  let bypass = false;
  let pending = Buffer.alloc(0);
  let textFragments: Buffer[] | undefined;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (bypass) return done(null, chunk);
      pending = Buffer.concat([pending, chunk]);
      if (waitingForHandshake) {
        const end = pending.indexOf('\r\n\r\n');
        if (end < 0) return done();
        const headers = pending.subarray(0, end + 4);
        this.push(headers);
        pending = pending.subarray(end + 4);
        waitingForHandshake = false;
        if (!/^HTTP\/1\.[01] 101 /.test(headers.toString('ascii'))) {
          bypass = true;
          return done(null, pending);
        }
      }
      for (let frame = readServerWebSocketFrame(pending); frame; frame = readServerWebSocketFrame(pending)) {
        const { flags, payload, byteLength } = frame;
        if (flags & 0x40) return done(new Error('Newer Home fixture received a compressed WebSocket message'));
        const opcode = flags & 0x0f;
        if (opcode === 1) textFragments = [];
        if (opcode === 1 || (opcode === 0 && textFragments)) {
          textFragments!.push(payload);
          if (flags & 0x80) {
            this.push(encodeServerWebSocketText(rewritePacket(Buffer.concat(textFragments!).toString('utf8'))));
            textFragments = undefined;
          }
        } else {
          this.push(pending.subarray(0, byteLength));
        }
        pending = pending.subarray(byteLength);
      }
      done();
    },
  });
}

/** Reads frames from the fixture's uncompressed WebSocket tunnel. */
function readWebSocketMessages(stream: Buffer, fromGuest = false): string[] {
  const messages: string[] = [];
  let parts: Buffer[] = [];
  const responseHeaderEnd = fromGuest ? 0 : stream.indexOf('\r\n\r\n') + 4;
  if (!fromGuest && responseHeaderEnd < 4) return messages;
  let offset = responseHeaderEnd;
  while (offset + 2 <= stream.length) {
    const flags = stream.readUInt8(offset);
    const size = stream.readUInt8(offset + 1);
    const masked = (size & 0x80) !== 0;
    let length = size & 0x7f;
    let header = length === 126 ? 4 : length === 127 ? 10 : 2;
    if (offset + header > stream.length) break;
    if (header === 4) length = stream.readUInt16BE(offset + 2);
    if (header === 10) length = Number(stream.readBigUInt64BE(offset + 2));
    const maskOffset = offset + header;
    if (masked) header += 4;
    const end = offset + header + length;
    if (end > stream.length) break;
    if (flags & 0x40) throw new Error('A compressed WebSocket message cannot be read');
    if ((flags & 0x08) === 0) {
      const payload = stream.subarray(offset + header, end);
      parts.push(masked ? Buffer.from(payload.map((value, index) => value ^ stream[maskOffset + index % 4]!)) : payload);
      if (flags & 0x80) { messages.push(Buffer.concat(parts).toString('utf8')); parts = []; }
    }
    offset = end;
  }
  return messages;
}

export async function startHttpRequestRecordingProxy(params: Readonly<{
  targetBaseUrl: string;
  /** Bind a real fixture ingress reachable from its guest network. */
  listenHost?: string;
  /** Expose the proxy through HTTPS while keeping its upstream target on loopback HTTP. */
  tls?: Readonly<{ key: string | Buffer; cert: string | Buffer }>;
  delayRequestMs?: (request: RecordedHttpProxyRequest) => number | Promise<number>;
  /** Attribute `clientPort` while the caller is connected. HTTP awaits this, while upgrades can proceed. */
  onRequestStart?: (request: RecordedHttpProxyRequest, clientConnectionId: number) => void | Promise<void>;
  /** Hold an upgrade before opening its upstream connection. */
  beforeForwardUpgrade?: (request: RecordedHttpProxyRequest) => void | Promise<void>;
  captureRequestBody?: boolean | ((request: RecordedHttpProxyRequest) => boolean);
  /** Opt in to the observed endpoint's body bound when the default capture would truncate it. */
  requestBodyMaxBytes?: number;
  /**
   * Retain decoded upstream response text each proxied request observed. Off by default so
   * ordinary proxy use keeps streaming responses without buffering credential material.
   */
  captureResponseBody?: boolean | ((request: RecordedHttpProxyRequest) => boolean);
  /** Retain what upgraded connections deliver, so a test can read what a daemon receives over its socket. */
  captureUpgradedMessages?: boolean;
  /** Add a future field to JSON answer and Socket.IO event objects at the test boundary. */
  simulateNewerHome?: boolean | (() => boolean | 'socket-ack');
  /** Return true to close this tunnel before forwarding the chunk with the matched packet. */
  disconnectBeforeWebSocketMessage?: (direction: 'toGuest' | 'fromGuest', message: string, connection: object) => boolean;
  /**
   * Replace selected upstream response bodies and optionally their status before forwarding,
   * modelling an endpoint that answers with something other than what the real target said.
   *
   * `when` decides eligibility from the request alone, before the request is forwarded. Enabling
   * rewrite therefore buffers only eligible responses — they are requested with
   * `accept-encoding: identity` and held in memory up to `maxBufferedBytes` (default
   * `RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES`) so the hook sees decoded text. Every other
   * request keeps streaming untouched. An eligible response larger than the cap fails closed with
   * `502` instead of buffering without bound. `entries()` always records the genuine upstream bytes.
   */
  rewriteResponseBody?: Readonly<{
    when: (request: RecordedHttpProxyRequest) => boolean;
    rewrite: (request: RecordedHttpProxyRequest, upstreamBody: string) => string | Promise<string>;
    /** Model a typed HTTP refusal while retaining the real upstream evidence. */
    statusCode?: number;
    maxBufferedBytes?: number;
  }>;
  beforeForwardResponse?: (
    request: RecordedHttpProxyRequest,
  ) => void | Promise<void>;
}>): Promise<HttpRequestRecordingProxy> {
  const target = new URL(params.targetBaseUrl);
  const newerHomeEnabled = () => typeof params.simulateNewerHome === 'function'
    ? params.simulateNewerHome()
    : params.simulateNewerHome === true;
  const newerHomeRewriter: NonNullable<typeof params.rewriteResponseBody> = {
    when: (request) => request.method !== 'HEAD' && isNewerHomeRoute(request.path),
    rewrite: (request, body) => isSocketIoPath(request.path)
      ? body.split('\x1e').map(packet => rewriteNewerHomeSocketPacket(packet, newerHomeEnabled() === 'socket-ack')).join('\x1e')
      : rewriteNewerHomeJson(body, request.path),
  };
  if (target.protocol !== 'http:') {
    throw new Error(`httpRequestRecordingProxy only supports http targets, got ${target.protocol}`);
  }

  let nextId = 1;
  let nextClientConnectionId = 1;
  const clientConnectionIds = new WeakMap<Socket, number>();
  const entries: MutableRecordedHttpProxyRequest[] = [];
  const sockets = new Set<Socket>();
  const upgradedStreams: Buffer[][] = [];
  const trackSocket = (socket: Socket): Socket => {
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
    });
    return socket;
  };

  const notifyRequestStart = (req: IncomingMessage, entry: MutableRecordedHttpProxyRequest) => {
    if (!params.onRequestStart) return;
    let connectionId = clientConnectionIds.get(req.socket);
    if (connectionId === undefined) {
      connectionId = nextClientConnectionId++;
      clientConnectionIds.set(req.socket, connectionId);
    }
    return params.onRequestStart(snapshot(entry), connectionId);
  };

  const begin = (req: IncomingMessage, upgraded: boolean) => {
    const entry: MutableRecordedHttpProxyRequest = {
      id: nextId,
      method: req.method ?? 'GET',
      path: req.url ?? '/',
      headers: cloneHeaders(req.headers),
      clientPort: req.socket.remotePort ?? null,
      startedAtMs: Date.now(),
      endedAtMs: null,
      statusCode: null,
      upgraded,
      error: null,
      responseBodyWireBytes: 0,
      responseContentEncoding: null,
      upgradedResponseWireBytes: 0,
      body: null,
      responseBody: null,
    };
    nextId += 1;
    entries.push(entry);
    return entry;
  };

  const observeRequestBody = (
    req: IncomingMessage,
    entry: MutableRecordedHttpProxyRequest,
  ): void => {
    const body = {
      text: '',
      byteLength: 0,
      truncated: false,
      complete: false,
    };
    entry.body = body;
    const bodyChunks: Buffer[] = [];
    let recordedBodyByteLength = 0;
    req.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      body.byteLength += bytes.byteLength;
      const remaining = (params.requestBodyMaxBytes ?? RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES)
        - recordedBodyByteLength;
      if (remaining > 0) {
        const recorded = bytes.subarray(0, remaining);
        bodyChunks.push(recorded);
        recordedBodyByteLength += recorded.byteLength;
      }
      body.truncated =
        body.byteLength > (params.requestBodyMaxBytes ?? RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES);
    });
    req.once('end', () => {
      body.text = Buffer.concat(bodyChunks).toString('utf8');
      body.complete = true;
    });
  };

  const observeResponseBody = (
    upstreamRes: IncomingMessage,
    entry: MutableRecordedHttpProxyRequest,
  ): void => {
    if (params.captureResponseBody !== true
      && !(typeof params.captureResponseBody === 'function' && params.captureResponseBody(snapshot(entry)))) return;
    const body = {
      text: '',
      byteLength: 0,
      truncated: false,
      complete: false,
    };
    entry.responseBody = body;
    const bodyChunks: Buffer[] = [];
    let recordedBodyByteLength = 0;
    upstreamRes.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      body.byteLength += bytes.byteLength;
      const remaining = RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES - recordedBodyByteLength;
      if (remaining > 0) {
        const recorded = bytes.subarray(0, remaining);
        bodyChunks.push(recorded);
        recordedBodyByteLength += recorded.byteLength;
      }
      body.truncated = body.byteLength > RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES;
    });
    upstreamRes.once('end', () => {
      const encoding = entry.responseContentEncoding?.trim().toLowerCase();
      // A truncated compressed stream cannot be decoded. The original body still
      // streams to the caller unchanged, and the capture remains incomplete.
      if (body.truncated && (encoding === 'br' || encoding === 'gzip')) return;
      try {
        const captured = Buffer.concat(bodyChunks);
        const options = { maxOutputLength: RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES };
        const decoded = encoding === 'br' ? brotliDecompressSync(captured, options)
          : encoding === 'gzip' ? gunzipSync(captured, options) : captured;
        body.text = decoded.toString('utf8');
        body.complete = true;
      } catch (error) {
        // Capture failures must not interrupt or alter the real forwarded response.
        entry.error = error instanceof Error ? error.message : String(error);
        if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
          body.truncated = true;
        }
      }
    });
  };

  const snapshot = (
    entry: MutableRecordedHttpProxyRequest,
  ): RecordedHttpProxyRequest => ({
    ...entry,
    headers: { ...entry.headers },
    body: entry.body ? { ...entry.body } : null,
    responseBody: entry.responseBody ? { ...entry.responseBody } : null,
  });

  /** Buffer an eligible upstream body up to the cap, rewrite it, and forward the replacement. */
  const forwardRewrittenResponse = (
    rewriter: NonNullable<typeof params.rewriteResponseBody>,
    upstreamRes: IncomingMessage,
    clientHeaders: IncomingMessage['headers'],
    res: ServerResponse,
    entry: MutableRecordedHttpProxyRequest,
    statusCode: number,
  ): void => {
    observeResponseBody(upstreamRes, entry);
    const maxBufferedBytes = rewriter.maxBufferedBytes
      ?? RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES;
    const chunks: Buffer[] = [];
    let bufferedByteLength = 0;
    let overflowed = false;
    upstreamRes.on('data', (chunk: Buffer | string) => {
      if (overflowed) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bufferedByteLength += bytes.byteLength;
      if (bufferedByteLength > maxBufferedBytes) {
        // Fail closed rather than growing the buffer without bound.
        overflowed = true;
        chunks.length = 0;
        upstreamRes.destroy();
        if (!res.headersSent) res.statusCode = 502;
        res.end('proxy response rewrite buffer exceeded');
        finish(entry, {
          statusCode: res.statusCode,
          error: `rewritten response exceeded ${maxBufferedBytes} bytes`,
        });
        return;
      }
      chunks.push(bytes);
    });
    upstreamRes.once('error', (error) => finish(entry, { error: error.message }));
    upstreamRes.once('end', async () => {
      if (overflowed) return;
      const upstreamBody = Buffer.concat(chunks).toString('utf8');
      let forwarded = upstreamBody;
      try {
        forwarded = await rewriter.rewrite(snapshot(entry), upstreamBody);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!res.headersSent) res.statusCode = 502;
        res.end('proxy response rewrite failed');
        finish(entry, { statusCode: res.statusCode, error: message });
        return;
      }
      if (res.destroyed) {
        finish(entry, { statusCode });
        return;
      }
      const forwardedBytes = Buffer.from(forwarded, 'utf8');
      const forwardedHeaders: Record<string, string | string[] | number> = {};
      for (const [key, value] of Object.entries(clientHeaders)) {
        if (value === undefined) continue;
        const lowered = key.toLowerCase();
        if (lowered === 'content-length' || lowered === 'transfer-encoding') continue;
        forwardedHeaders[key] = value;
      }
      forwardedHeaders['content-length'] = forwardedBytes.byteLength;
      res.writeHead(rewriter.statusCode ?? statusCode,
        rewriter.statusCode === undefined ? upstreamRes.statusMessage : undefined, forwardedHeaders);
      res.end(forwardedBytes);
      finish(entry, { statusCode });
    });
    upstreamRes.resume();
  };

  const finish = (entry: ReturnType<typeof begin>, patch?: { statusCode?: number | null; error?: string | null }) => {
    if (entry.endedAtMs !== null) return;
    if (patch && 'statusCode' in patch) entry.statusCode = patch.statusCode ?? null;
    if (patch && 'error' in patch) entry.error = patch.error ?? null;
    entry.endedAtMs = Date.now();
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const entry = begin(req, false);
    let captureRequestBody = false;
    try {
      await notifyRequestStart(req, entry);
      if (res.destroyed) {
        finish(entry, { error: 'client disconnected before forwarding' });
        return;
      }
      const delayMs = normalizeDelayMs(await params.delayRequestMs?.(entry));
      if (delayMs > 0) await sleep(delayMs);
      captureRequestBody = params.captureRequestBody === true
        || (
          typeof params.captureRequestBody === 'function'
          && params.captureRequestBody(snapshot(entry))
        );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.statusCode = 502;
      res.end('proxy delay failed');
      finish(entry, { statusCode: 502, error: message });
      return;
    }

    const rewriter = params.rewriteResponseBody;
    let rewriteResponseBody: typeof rewriter = undefined;
    try {
      if (rewriter?.when(snapshot(entry))) rewriteResponseBody = rewriter;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.statusCode = 502;
      res.end('proxy rewrite eligibility failed');
      finish(entry, { statusCode: 502, error: message });
      return;
    }
    const headers = { ...req.headers, host: target.host };
    // A rewritten body is composed from decoded text, so ask upstream for identity encoding.
    // Only eligible requests pay that cost; every other request streams as it did before.
    const newerHome = newerHomeEnabled();
    const simulateNewerHome = newerHomeRewriter.when(snapshot(entry))
      && (newerHome === true || (newerHome === 'socket-ack' && isSocketIoPath(entry.path)));
    if (rewriteResponseBody || simulateNewerHome) headers['accept-encoding'] = 'identity';
    const upstream = httpRequest({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: req.url,
      headers,
    }, (upstreamRes) => {
      const statusCode = upstreamRes.statusCode ?? 502;
      entry.statusCode = statusCode;
      const { connection, 'keep-alive': _upstreamKeepAlive, ...clientHeaders } = upstreamRes.headers;
      // Node advertises the lifetime of this client socket. Home's headers
      // describe the separate socket between the recorder and Home.
      for (const name of connection?.split(',') ?? []) {
        delete clientHeaders[name.trim().toLowerCase()];
      }
      upstreamRes.pause();
      const encoding = upstreamRes.headers['content-encoding'];
      entry.responseContentEncoding = Array.isArray(encoding) ? encoding.join(', ') : encoding ?? null;
      // Observe without retaining or changing negotiated compression.
      upstreamRes.on('data', (chunk: Buffer | string) => {
        entry.responseBodyWireBytes += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk);
      });
      void (async () => {
        try {
          await params.beforeForwardResponse?.(snapshot(entry));
          if (res.destroyed) {
            upstreamRes.destroy();
            finish(entry, { statusCode });
            return;
          }
          if (rewriteResponseBody) {
            forwardRewrittenResponse(rewriteResponseBody, upstreamRes, clientHeaders, res, entry, statusCode);
            return;
          }
          const contentType = upstreamRes.headers['content-type'] ?? '';
          if (simulateNewerHome && (
            /\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(contentType)
            || (isSocketIoPath(entry.path) && /\btext\/plain\b/i.test(contentType))
          )) {
            forwardRewrittenResponse(newerHomeRewriter, upstreamRes, clientHeaders, res, entry, statusCode);
            return;
          }
          res.writeHead(statusCode, upstreamRes.statusMessage, clientHeaders);
          observeResponseBody(upstreamRes, entry);
          upstreamRes.pipe(res);
          upstreamRes.once('end', () => finish(entry, { statusCode }));
          upstreamRes.once('error', (error) => finish(entry, { error: error.message }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // A fixture hook failure becomes the client's 502; record why so the journey's
          // downstream refusal can be traced to it. Bodies are never logged.
          console.error('[http-recording-proxy] beforeForwardResponse failed; answering 502', {
            method: entry.method, path: entry.path.split('?', 1)[0], upstreamStatus: statusCode, message,
            stack: error instanceof Error ? error.stack : undefined,
          });
          upstreamRes.destroy();
          if (!res.headersSent) {
            res.statusCode = 502;
          }
          res.end('proxy response latch failed');
          finish(entry, { statusCode: res.statusCode, error: message });
        }
      })();
    });

    upstream.once('error', (error) => {
      if (!res.headersSent) {
        res.statusCode = 502;
      }
      res.end('proxy upstream failed');
      finish(entry, { statusCode: res.statusCode, error: error.message });
    });
    res.once('close', () => finish(entry, { statusCode: res.statusCode || null }));
    if (captureRequestBody) observeRequestBody(req, entry);
    req.pipe(upstream);
  };
  const server = params.tls
    ? createHttpsServer(params.tls, handleRequest)
    : createServer(handleRequest);
  server.keepAliveTimeout = SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1;

  server.on('connection', (socket) => {
    trackSocket(socket);
  });

  server.on('upgrade', (req, socket, head) => {
    const entry = begin(req, true);
    // Upgraded connections stay open, so attribution may complete while the tunnel is established.
    void Promise.resolve(notifyRequestStart(req, entry)).catch(() => {});
    let targetSocket: Socket | undefined;
    socket.once('close', () => {
      finish(entry);
      targetSocket?.destroy();
    });
    socket.once('error', (error) => {
      finish(entry, { error: error.message });
      socket.destroy();
    });
    const forwardUpgrade = () => {
      if (socket.destroyed) return;
      const upstream = trackSocket(connect({ host: target.hostname, port: Number(target.port) }));
      targetSocket = upstream;
      const received: Buffer[] = [];
      if (params.captureUpgradedMessages) upgradedStreams.push(received);
      const disconnect = params.disconnectBeforeWebSocketMessage;
      const inspect = (direction: 'toGuest' | 'fromGuest', source: Duplex, destination: Duplex, chunks: Buffer[]) => {
        let read = 0;
        return (chunk: Buffer) => {
          chunks.push(chunk);
          const messages = readWebSocketMessages(Buffer.concat(chunks), direction === 'fromGuest');
          if (messages.slice(read).some(message => disconnect?.(direction, message, entry))) {
            socket.destroy();
            upstream.destroy();
            return;
          }
          read = messages.length;
          if (!destination.write(chunk)) {
            source.pause();
            destination.once('drain', () => source.resume());
          }
        };
      };
      const fromGuest = inspect('fromGuest', socket, upstream, []);
      const rewriteSocket = params.simulateNewerHome !== undefined && params.simulateNewerHome !== false
        && isSocketIoPath(entry.path);
      const outbound = rewriteSocket
        ? createNewerHomeSocketRewriter(packet => {
            const newerHome = newerHomeEnabled();
            return newerHome ? rewriteNewerHomeSocketPacket(packet, newerHome === 'socket-ack') : packet;
          })
        : upstream;
      if (rewriteSocket) {
        outbound.once('error', (error) => {
          finish(entry, { error: error.message });
          socket.destroy();
          upstream.destroy();
        });
      }
      const toGuest = inspect('toGuest', outbound, socket, received);
      upstream.on('data', (chunk: Buffer) => {
        entry.upgradedResponseWireBytes += chunk.byteLength;
      });
      outbound.on('data', (chunk: Buffer) => {
        if (disconnect) toGuest(chunk);
        else if (params.captureUpgradedMessages) received.push(chunk);
      });
      upstream.once('connect', () => {
        upstream.write(`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}\r\n`);
        upstream.write(headerLinesFromRawHeaders(rewriteSocket
          ? req.rawHeaders.filter((_part, index, headers) =>
            headers[index - index % 2]?.toLowerCase() !== 'sec-websocket-extensions')
          : req.rawHeaders));
        if (outbound !== upstream) upstream.pipe(outbound);
        upstream.write('\r\n');
        if (disconnect) {
          if (head.length > 0) fromGuest(head);
          socket.on('data', fromGuest);
        } else {
          if (head.length > 0) upstream.write(head);
          socket.pipe(upstream);
          outbound.pipe(socket);
        }
      });
      upstream.once('error', (error) => {
        finish(entry, { error: error.message });
        socket.destroy();
      });
      upstream.once('close', () => socket.destroy());
    };
    const beforeForwardUpgrade = params.beforeForwardUpgrade;
    if (!beforeForwardUpgrade) {
      forwardUpgrade();
      return;
    }
    void Promise.resolve().then(() => beforeForwardUpgrade(snapshot(entry))).then(forwardUpgrade).catch((error: unknown) => {
      finish(entry, { error: error instanceof Error ? error.message : String(error) });
      socket.destroy();
    });
  });

  const listenHost = params.listenHost ?? '127.0.0.1';
  server.listen(0, listenHost);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('http request recording proxy missing address');

  return {
    baseUrl: `${params.tls ? 'https' : 'http'}://${listenHost.includes(':') ? `[${listenHost}]` : listenHost}:${address.port}`,
    entries: () => entries.map(snapshot),
    clear: () => {
      entries.length = 0;
    },
    upgradedMessages: () => upgradedStreams.flatMap(chunks => readWebSocketMessages(Buffer.concat(chunks))),
    count: (predicate) => entries.filter((entry) => predicate ? predicate(entry) : true).length,
    maxConcurrent: (predicate) => {
      const selected = entries.filter((entry) => predicate ? predicate(entry) : true);
      const events: Array<{ at: number; delta: 1 | -1 }> = [];
      for (const entry of selected) {
        events.push({ at: entry.startedAtMs, delta: 1 });
        events.push({ at: entry.endedAtMs ?? Date.now(), delta: -1 });
      }
      events.sort((a, b) => a.at === b.at ? b.delta - a.delta : a.at - b.at);
      let active = 0;
      let max = 0;
      for (const event of events) {
        active += event.delta;
        max = Math.max(max, active);
      }
      return max;
    },
    dropConnections: () => { for (const socket of sockets) socket.destroy(); },
    stop: async () => {
      const closed = once(server, 'close').catch(() => {});
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
      await closed;
    },
  };
}
