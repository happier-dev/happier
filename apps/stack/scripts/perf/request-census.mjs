#!/usr/bin/env node
// P03 request census (development QA tooling): per-screen and per-flow server
// request, socket event and full-snapshot read counts, plus React commit/render
// counts and long-task blocked time from this directory's browser probe, on a
// live QA stack, with count budgets. It attaches to an existing QA browser (dev-targets browser
// start) through the Stack CDP transport and reuses this directory's route and
// socket classifiers. It never launches or stops a browser, server or daemon,
// never signs in and never records headers, bodies, query values or text.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { METHODS } from 'node:http';
import { RPC_METHODS } from '../../../../packages/protocol/src/rpc/methods.ts';
import { compactRequestOriginFrame, encodeRequestOrigin, readRequestOrigin, REQUEST_ORIGIN_HEADER } from '../../../../packages/protocol/src/telemetryRequestOrigin.ts';
import { readSqlStatementFingerprints } from './justification.mjs';
import { browserJourneyNames, browserJourneyPath, controlledIdleWindowMs, journeys, readJourneyDefinition, registeredBudgets } from './journeys/registry.mjs';
import { bindJourneyBrowser, runBrowserJourneyStep } from './journeys/browser-steps.mjs';
import { howYouWorkEvidenceRoute, summarizeHowYouWorkEvidenceRequest } from './journeys/usage.mjs';
import { networkRouteClass, readCaptureRequestId, requestFingerprint, safeUrl, socketFrameClassification } from './analysis.mjs';
import { trackNetworkResponseStatus } from './cdp.mjs';

// Route classes that materialize collections, including paged reads.
export const SNAPSHOT_ROUTE_CLASSES = Object.freeze(['session-read-batch', 'session-list', 'organization-full', 'machine-list', 'artifact-list']);
const TOTALS = ['requests', 'socketEvents', 'snapshotReads', 'commits', 'renders'];
const transportRoute = /^(?:GET|POST) \/v1\/updates\/?$/u;
const COUNT_GROUPS = ['routes', 'socket', 'repeatReadsAfterSocket'];
const RESPONSE_BYTE_FIELDS = { httpEncoded: 'encoded', httpDecoded: 'decoded', httpBodyWire: 'bodyWire' };
// Only observations projected by the recorder may enter detailed Session evidence.
const sessionCensusEvidence = Symbol('session census evidence');
const sessionReadBatchRoute = 'POST /v2/sessions/read-batch';
const sessionUpdateIdFields = new Map([
  ['new-session', 'id'], ['update-session', 'id'], ['delete-session', 'sid'],
  ['new-message', 'sid'], ['message-updated', 'sid'], ['pending-changed', 'sid'],
]);

function responseByteField(metric) {
  if (!Object.hasOwn(RESPONSE_BYTE_FIELDS, metric)) throw new Error(`Unknown response-byte metric: ${metric}`);
  return RESPONSE_BYTE_FIELDS[metric];
}

const isByteCount = value => Number.isSafeInteger(value) && value >= 0;

export function censusRouteKey(method, url) {
  const path = new URL(safeUrl(url), 'http://relative.invalid').pathname
    .split('/').map(segment => {
      if (/^\d+$/.test(segment)) return ':n';
      const id = segment.split(/:|%3a/iu).at(-1);
      return id.length >= 16 && /\d/.test(id) && /^[A-Za-z0-9_-]+$/.test(id) ? ':id' : segment;
    }).join('/');
  return `${method} ${path}`;
}

// Home logs supply registered route templates. Mounted runners can also pass
// known public templates for browser-only captures. Everything else keeps its
// count and byte profile under a window-local label with no URL path material.
export function createPrivateCensusRouteKey(templates, source) {
  const known = [...new Set(templates)].filter(template => /^\/[a-z0-9_/:.*-]*$/iu.test(template));
  const exact = new Set(known);
  const parameterized = known.filter(template => /[:*]/u.test(template)).map(template => ({ template,
    match: new RegExp('^' + template.split('/').map(segment => segment === '*' ? '.*'
      : segment.startsWith(':') ? '[^/]+' : segment.replace(/\./gu, '\\.')).join('/') + '$', 'u'),
  }));
  const aliases = new Map();
  return (method, url) => {
    const path = new URL(safeUrl(url), 'http://relative.invalid').pathname;
    let label = exact.has(path) ? path : parameterized.find(({ match }) => match.test(path))?.template;
    if (!label) {
      const shape = censusRouteKey('', url).slice(1);
      label = aliases.get(shape);
      if (!label) {
        label = `[${source ? `${source} ` : ''}route ${aliases.size + 1}]`;
        aliases.set(shape, label);
      }
    }
    return `${METHODS.includes(method) ? method : 'OTHER'} ${label}`;
  };
}

// A long task blocks input for the part beyond 50 ms (the long-task threshold).
const blockedMs = longTasks => Math.round(longTasks.reduce((sum, task) => sum + Math.max(0, task.durationMs - 50), 0));

function summarizeProbe(probe) {
  if (!probe) return {};
  const topRenders = Object.fromEntries(Object.entries(probe.components ?? {})
    .map(([name, row]) => [name, row.renders]).sort((a, b) => b[1] - a[1]).slice(0, 12));
  const roots = probe.diagnostics?.updateRoots;
  return { commits: probe.commits, renders: probe.renders, blockedMs: blockedMs(probe.longTasks ?? []), longTasks: (probe.longTasks ?? []).length, topRenders,
    ...(roots ? { updateRoots: Object.fromEntries(Object.entries(roots).sort((a, b) => b[1] - a[1]).slice(0, 12)) } : {}) };
}

// One flow window: requests started inside it, socket frames received/sent inside
// it and, when the browser probe ran, the React work it recorded.
export function summarizeCensusFlow({ flow = 'unspecified', requests = [], frames = [], probe = null, preflights = [], assets = [],
  pushWindows = [], rpcCalls = [], usableAt = null, includeRequests = false, includeRequestIds = true, wholeFlow = false,
  revisedUsageSessionIds = [], routeKey = censusRouteKey }) {
  const routes = {}, routeClasses = {}, socket = {}, wakeKinds = {}, routeBytes = {}, socketBytes = {}, routeFields = {}, socketFields = {};
  const usageEvidence = flow === 'usageHowYouWork' ? {
    discovery: 0, exact: 0, transcriptSessions: 0, distinctTranscriptSessions: 0, unclassified: 0, sessionPatches: 0,
  } : null;
  const retainedEvidence = usageEvidence && revisedUsageSessionIds !== null ? {
    remaining: { compact: new Set(revisedUsageSessionIds), exact: new Set(revisedUsageSessionIds) },
    revisedSessions: revisedUsageSessionIds.length,
    compactSessions: 0,
    rereadRequests: 0,
    unexpectedSessions: 0,
  } : null;
  const bytes = { up: 0, httpEncoded: 0, httpDecoded: 0, preflights: preflights.length, preflightEncoded: 0,
    assets: assets.length, assetsCached: 0, assetEncoded: 0, assetDecoded: 0, wsUp: 0, wsDown: 0, wsFramesUp: 0, wsFramesDown: 0, wsDownMaxFrame: 0, wsDownFramesOver1KiB: 0,
    repeatedResponses: 0, repeatedEncoded: 0 };
  const seenBodies = new Set();
  const sessionUpdates = [];
  const missingBodyWire = new Set();
  const missingEncoded = new Set(), missingDecoded = new Set();
  let snapshotReads = 0, socketEvents = 0, firstSocketEventAt = Infinity;
  for (const request of requests) {
    const key = routeKey(request.method, request.url);
    routes[key] = (routes[key] ?? 0) + 1;
    if (usageEvidence) {
      if (key === howYouWorkEvidenceRoute) {
        const demand = request.usageEvidence;
        if (demand?.kind === 'discovery') usageEvidence.discovery++;
        else if (demand?.kind === 'exact') {
          usageEvidence.exact++;
          if (request.status === 200 && request.decodedBytes > 0) {
            usageEvidence.transcriptSessions += demand.sessions;
            usageEvidence.distinctTranscriptSessions += demand.distinctSessions;
          }
        } else if (demand?.kind !== 'compact' || !retainedEvidence) usageEvidence.unclassified++;
        if (retainedEvidence && demand?.sessionIds &&
            (demand.kind === 'compact' || demand.kind === 'exact')) {
          const complete = request.status === 200 && request.decodedBytes > 0;
          const remaining = retainedEvidence.remaining[demand.kind];
          for (const id of demand.sessionIds) {
            if (!complete || !remaining.delete(id)) retainedEvidence.unexpectedSessions++;
          }
          if (complete && demand.kind === 'compact') retainedEvidence.compactSessions += demand.sessions;
          retainedEvidence.rereadRequests++;
        }
      } else if (key.startsWith('PATCH /v2/sessions/') || key.startsWith('PATCH /v1/sessions/')) {
        usageEvidence.sessionPatches++;
      }
    }
    // Bytes: request body up, response wire (headers + compressed body) and decoded body down.
    if (request.fieldWeights) {
      const weights = routeFields[key] ??= {};
      for (const [path, size] of Object.entries(request.fieldWeights)) weights[path] = (weights[path] ?? 0) + size;
    }
    const row = routeBytes[key] ??= { count: 0, up: 0, encoded: 0, decoded: 0 };
    row.count++; row.up += request.requestBytes ?? 0; row.encoded += request.encodedBytes ?? 0; row.decoded += request.decodedBytes ?? 0;
    if (isByteCount(request.responseBodyWireBytes)) row.bodyWire = (row.bodyWire ?? 0) + request.responseBodyWireBytes;
    else missingBodyWire.add(key);
    if (!isByteCount(request.encodedBytes)) missingEncoded.add(key);
    if (!isByteCount(request.decodedBytes)) missingDecoded.add(key);
    bytes.up += request.requestBytes ?? 0; bytes.httpEncoded += request.encodedBytes ?? 0; bytes.httpDecoded += request.decodedBytes ?? 0;
    // A response whose body equals an earlier one for the same route in this flow carried nothing new.
    if (request.bodyHash) {
      const bodyKey = `${key} ${request.bodyHash}`;
      if (seenBodies.has(bodyKey)) { bytes.repeatedResponses++; bytes.repeatedEncoded += request.encodedBytes ?? 0; } else seenBodies.add(bodyKey);
    }
    const routeClass = request.external ? 'other' : networkRouteClass(request.url, request.method);
    routeClasses[routeClass] = (routeClasses[routeClass] ?? 0) + 1;
    if (SNAPSHOT_ROUTE_CLASSES.includes(routeClass)) snapshotReads++;
  }
  for (const route of missingBodyWire) delete routeBytes[route].bodyWire;
  if (wholeFlow) {
    for (const route of missingEncoded) delete routeBytes[route].encoded;
    for (const route of missingDecoded) delete routeBytes[route].decoded;
    if (missingEncoded.size) delete bytes.httpEncoded;
    if (missingDecoded.size) delete bytes.httpDecoded;
  }
  if ((wholeFlow || requests.length) && !missingBodyWire.size) {
    bytes.httpBodyWire = Object.values(routeBytes).reduce((total, row) => total + row.bodyWire, 0);
  }
  for (const preflight of preflights) bytes.preflightEncoded += preflight.encodedBytes ?? 0;
  for (const asset of assets) {
    if (asset.cached) bytes.assetsCached++;
    bytes.assetEncoded += asset.encodedBytes ?? 0; bytes.assetDecoded += asset.decodedBytes ?? 0;
  }
  Object.assign(bytes, socketDeflateEstimate(frames));
  for (const frame of frames) {
    // Socket.IO frames are uncompressed text unless permessage-deflate is negotiated, so payload length ≈ wire bytes.
    const size = (frame.payload ?? '').length;
    if (frame.direction === 'sent') { bytes.wsUp += size; bytes.wsFramesUp++; bytes.up += size; } else {
      bytes.wsDown += size; bytes.wsFramesDown++;
      // Frame sizes: the largest and how many reach the 1 KiB compression threshold.
      bytes.wsDownMaxFrame = Math.max(bytes.wsDownMaxFrame, size); if (size >= 1024) bytes.wsDownFramesOver1KiB++;
    }
    const evidence = frame[sessionCensusEvidence];
    const row = evidence?.classification ?? socketFrameClassification(frame.payload ?? '', frame.opcode ?? 1);
    if (row.kind !== 'event') continue;
    socketEvents++;
    if (frame.direction === 'received' && Number.isFinite(frame.timestamp)) {
      firstSocketEventAt = Math.min(firstSocketEventAt, frame.timestamp);
    }
    const key = `${frame.direction} ${row.event}/${row.type}`;
    socket[key] = (socket[key] ?? 0) + 1;
    socketBytes[key] = (socketBytes[key] ?? 0) + size;
    if (frame.fieldWeights) {
      const weights = socketFields[key] ??= {};
      for (const [path, weight] of Object.entries(frame.fieldWeights)) weights[path] = (weights[path] ?? 0) + weight;
    }
    if (row.type === 'account-change') {
      for (const kind of accountChangeKinds(frame.payload)) wakeKinds[kind] = (wakeKinds[kind] ?? 0) + 1;
    }
    if (includeRequests && evidence?.update) {
      sessionUpdates.push({ ...evidence.update, phase: captureCode(frame.phase),
        ...(Number.isFinite(frame.timestamp) ? { timestamp: frame.timestamp } : {}) });
    }
  }
  if (retainedEvidence) {
    // IDs stay in this capture. The registry gets only counts and exact-match failures.
    usageEvidence.retainedMismatches = retainedEvidence.unexpectedSessions
      + retainedEvidence.remaining.compact.size + retainedEvidence.remaining.exact.size;
    usageEvidence.revisedSessions = retainedEvidence.revisedSessions;
    usageEvidence.compactSessions = retainedEvidence.compactSessions;
    usageEvidence.rereadRequests = retainedEvidence.rereadRequests;
  }
  const repeatReadsAfterSocket = repeatedReadsAfter(requests, firstSocketEventAt, routeKey);
  const { attribution, requestDetails } = summarizeRequestAttribution({ flow, requests, frames, rpcCalls, pushWindows, usableAt,
    includeRequests, includeRequestIds, routeKey });
  return { requests: requests.length, socketEvents, snapshotReads, routes, routeClasses, socket, wakeKinds, bytes, routeBytes, socketBytes, repeatReadsAfterSocket, attribution, ...(usageEvidence ? { usageEvidence } : {}), ...(includeRequests ? { requestDetails } : {}), ...(sessionUpdates.length ? { sessionUpdates } : {}), ...(Object.keys(routeFields).length ? { routeFields } : {}), ...(Object.keys(socketFields).length ? { socketFields } : {}), ...summarizeProbe(probe) };
}

const knownRpcMethods = new Set(Object.values(RPC_METHODS));
const readOnlyMethods = new Set(['GET', 'HEAD']);
const processRoles = new Set(['ui', 'cli', 'daemon', 'session-host', 'runner']);

function attributedRpcCall(frame, salt) {
  if (frame.direction !== 'sent' || (frame.opcode ?? 1) !== 1) return null;
  const payload = frame.payload ?? '';
  // Client Socket.IO EVENT frames may contain an acknowledgement number.
  const callPrefix = /^42(?:\d+)?\["rpc-call",/u.exec(payload);
  if (!callPrefix) return null;
  try {
    const [, call] = JSON.parse(payload.slice(payload.indexOf('[')));
    const method = typeof call?.method === 'string' ? call.method.slice(call.method.indexOf(':') + 1) : '';
    if (!method) return null;
    const { traceId, requestId, requestOrigin, ...callContent } = call;
    return { endpoint: `RPC ${knownRpcMethods.has(method) ? method : 'other'}`,
      timestamp: frame.timestamp, process: frame.process ?? 'ui', origin: readRequestOrigin(requestOrigin),
      requestId: readCaptureRequestId(requestId ?? traceId),
      phase: frame.phase, trigger: frame.trigger, requestBytes: Buffer.byteLength(payload),
      fingerprint: requestFingerprint({ method: 'RPC', postData: JSON.stringify(callContent) }, salt) };
  } catch {
    return null;
  }
}

// Timing identifies the measured phase. Only a collector that observes a
// causal trigger can supply its code; a browser initiator type is separate.
const captureCode = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(value) ? value : 'unobserved';

const requestMeasurements = ['durationMs', 'requestBytes', 'responseBytes', 'encodedBytes', 'decodedBytes', 'responseBodyWireBytes', 'sqlStatements'];
const observedMetric = (request, metric) => metric === 'durationMs'
  ? Number.isFinite(request[metric]) && request[metric] >= 0 : isByteCount(request[metric]);

function compactInitiatorFrame(frame) {
  return compactRequestOriginFrame(frame)
    ?? /\/(?:_expo\/static\/js\/web\/)([a-z0-9._-]+\.js:[1-9]\d{0,7}:[1-9]\d{0,7})$/iu.exec(frame)?.[1];
}

function summarizeRequestAttribution({ flow, requests, frames, rpcCalls, pushWindows, usableAt, includeRequests, includeRequestIds, routeKey }) {
  const requestDetails = [];
  const groups = new Map();
  const salt = randomBytes(16);
  const browserRpcCalls = frames.map(frame => attributedRpcCall(frame, salt)).filter(Boolean);
  const seenRequests = new Set();
  const order = request => Number.isFinite(request.timestamp) ? request.timestamp : Infinity;
  for (const request of [...requests, ...rpcCalls, ...browserRpcCalls].sort((a, b) => order(a) - order(b))) {
    const origin = typeof request.origin === 'string' ? readRequestOrigin(request.origin)
      : request.origin ? readRequestOrigin(encodeRequestOrigin(request.origin)) : undefined;
    const endpoint = request.endpoint ?? routeKey(request.method, request.url);
    const process = origin?.process ?? (processRoles.has(request.process) ? request.process : 'unattributed');
    const owner = origin?.owner ?? 'unattributed';
    const purpose = origin?.purpose ?? 'unattributed';
    const callSite = origin?.callSite ?? 'unattributed';
    if (includeRequests) {
      const sqlFingerprints = readSqlStatementFingerprints(request.sqlFingerprints);
      const requestId = includeRequestIds && readCaptureRequestId(request.requestId);
      const sessionReadBatch = request[sessionCensusEvidence];
      requestDetails.push({ order: requestDetails.length + 1, endpoint, process, owner, purpose, callSite,
        ...(requestId ? { requestId } : {}),
        ...(Number.isInteger(request.wireStatus) ? { wireStatus: request.wireStatus } : {}),
        ...(Number.isFinite(request.timestamp) ? { timestamp: request.timestamp } : {}),
        phase: captureCode(request.phase), trigger: captureCode(request.trigger), initiator: captureCode(request.initiator),
        initiatorStack: Array.isArray(request.initiatorStack) ? request.initiatorStack.filter(frame => typeof frame === 'string').map(compactInitiatorFrame).filter(Boolean) : [],
        ...(sessionReadBatch ? { sessionReadBatch } : {}),
        ...(sqlFingerprints && { sqlFingerprints }),
        ...Object.fromEntries(requestMeasurements.filter(metric => observedMetric(request, metric)).map(metric => [metric, request[metric]])) });
    }
    const key = JSON.stringify([flow, endpoint, process, owner, purpose, callSite]);
    const entry = groups.get(key) ?? {
      row: { flow, endpoint, process, owner, purpose, callSite, count: 0, repeated: 0,
        fanOutTargets: 0, readsWhilePushOpen: 0, unusedCriticalReads: 0, criticalReadObservations: 0 },
      targets: new Set(), activePushReads: new Map(),
    };
    groups.set(key, entry);
    entry.row.count++;
    for (const metric of requestMeasurements) {
      const observed = request[metric];
      if (!observedMetric(request, metric)) continue;
      const measurements = entry.row.measurements ??= {};
      const measurement = measurements[metric] ??= { count: 0, total: 0 };
      measurement.count++;
      measurement.total += observed;
    }
    const readOnly = request.readOnly ?? readOnlyMethods.has(request.method);
    const exact = Object.hasOwn(request, 'fingerprint') ? request.fingerprint
      : readOnlyMethods.has(request.method) ? request.url : undefined;
    const identity = typeof exact === 'string'
      ? JSON.stringify([request.journeyId ?? flow, process, endpoint, exact]) : undefined;
    if (identity) {
      if (seenRequests.has(identity)) entry.row.repeated++;
      seenRequests.add(identity);
    }
    if (!readOnly) continue;
    // A fan-out candidate needs distinct item paths with a common route shape.
    if (request.url && censusRouteKey(request.method, request.url).includes('/:id')) {
      entry.targets.add(new URL(request.url, 'http://relative.invalid').pathname);
    }
    if (identity && pushWindows.some(push => push.process === process
        && request.timestamp >= push.openedAt && request.timestamp < (push.closedAt ?? Infinity))) {
      entry.activePushReads.set(identity, (entry.activePushReads.get(identity) ?? 0) + 1);
    }
    const observation = request.disposition;
    if (Number.isFinite(usableAt) && observation?.criticalPath
        && (observation.outcome === 'used' || observation.outcome === 'discarded')
        && request.timestamp <= usableAt && request.timestamp <= observation.timestamp) {
      entry.row.criticalReadObservations++;
      if (observation.outcome === 'discarded' || observation.timestamp > usableAt) entry.row.unusedCriticalReads++;
    }
  }
  const attribution = [...groups.values()].map(({ row, targets, activePushReads }) => ({
    ...row, fanOutTargets: targets.size > 1 ? targets.size : 0,
    readsWhilePushOpen: [...activePushReads.values()].reduce((sum, count) => sum + (count >= 3 ? count : 0), 0),
  })).sort((a, b) => [a.flow, a.endpoint, a.process, a.owner, a.purpose, a.callSite].join(' ').localeCompare(
    [b.flow, b.endpoint, b.process, b.owner, b.purpose, b.callSite].join(' ')));
  return { attribution, requestDetails };
}

// Three identical reads after a socket event surface a poll candidate. Timing alone
// cannot establish the triggering callback. Exact URLs and digests stay in memory.
function repeatedReadsAfter(requests, firstSocketEventAt, routeKey) {
  const routes = {};
  if (!Number.isFinite(firstSocketEventAt)) return routes;
  const repeated = new Map();
  for (const request of requests) {
    if (request.method !== 'GET' || !request.bodyHash || !(request.timestamp > firstSocketEventAt)) continue;
    const key = JSON.stringify([request.url, request.bodyHash]);
    const entry = repeated.get(key) ?? { url: request.url, count: 0 };
    entry.count++;
    repeated.set(key, entry);
  }
  for (const { url, count } of repeated.values()) {
    if (count < 3) continue;
    const key = routeKey('GET', url);
    routes[key] = (routes[key] ?? 0) + count;
  }
  return routes;
}

// What permessage-deflate would put on the wire for the received text frames:
// per message without context takeover (each frame alone) and with one shared
// context (a long-lived connection keeps its window), both above a 1 KiB threshold.
export function socketDeflateEstimate(frames) {
  let wsDownDeflatedAlone = 0, wsDownDeflatedShared = 0, window = Buffer.alloc(0);
  for (const frame of frames) {
    if (frame.direction !== 'received' || (frame.opcode ?? 1) !== 1) continue;
    const payload = Buffer.from(frame.payload ?? '');
    if (payload.length < 1024) { wsDownDeflatedAlone += payload.length; wsDownDeflatedShared += payload.length; continue; }
    // The trailing 4-byte sync marker is stripped on the wire (RFC 7692 §7.2.1).
    wsDownDeflatedAlone += deflateRawSync(payload).length - 4;
    // A shared context sees the previous 32 KiB of compressed traffic as its dictionary.
    wsDownDeflatedShared += (window.length ? deflateRawSync(payload, { dictionary: window }) : deflateRawSync(payload)).length - 4;
    window = Buffer.concat([window, payload]).subarray(-32768);
  }
  return { wsDownDeflatedAlone, wsDownDeflatedShared };
}

// Only the change-kind vocabulary is read from a wake; ids and values are not.
function accountChangeKinds(payload) {
  try {
    const body = JSON.parse(payload.slice(payload.indexOf('[')))[1]?.body;
    return Array.isArray(body?.changeKinds) ? body.changeKinds.filter(kind => /^[a-z-]{1,40}$/.test(kind)) : [];
  } catch { return []; }
}

function idleApplicationRoutes(observed, idleMs) {
  if (observed.idleMs !== idleMs || !isByteCount(observed.windowMs) || observed.windowMs < idleMs ||
      !observed.routes || !Array.isArray(observed.attribution)) return null;
  const routes = Object.entries(observed.routes);
  if (!routes.every(([, count]) => isByteCount(count)) ||
      routes.reduce((total, [, count]) => total + count, 0) !== observed.requests) return null;
  const application = new Map(routes.filter(([route]) => !transportRoute.test(route)));
  for (const row of observed.attribution) {
    if (!row.endpoint?.startsWith('RPC ')) continue;
    if (!isByteCount(row.count)) return null;
    application.set(row.endpoint, (application.get(row.endpoint) ?? 0) + row.count);
  }
  return application;
}

// Budget = the accepted measured count. Any flow total, route or socket key above
// its budget fails; a key without a budget has budget 0. A null route-byte
// value leaves that measure to the flow total. Decreases are reported so the
// budget can be lowered deliberately.
export function checkCensusBudgets(run, budgets) {
  const failures = [], decreases = [], notRun = [];
  for (const [flow, budget] of Object.entries(budgets.flows ?? {})) {
    const observed = run.flows?.[flow];
    if (!observed || observed.status !== 'ok') { notRun.push(flow); continue; }
    if (budget.idleMs !== undefined) {
      if (budget.idleMs !== controlledIdleWindowMs) throw new Error(`Invalid ${flow} idle window budget`);
      const routes = idleApplicationRoutes(observed, budget.idleMs);
      if (!routes) { notRun.push(flow); continue; }
      for (const [route, count] of routes) {
        if (count > 0) failures.push({ flow, metric: `idleRoutes:${route}`, budget: 0, observed: count });
      }
      continue;
    }
    if (budget.repeatReadsAfterSocket && !observed.repeatReadsAfterSocket) { notRun.push(flow); continue; }
    if (budget.usageEvidence && observed.usageEvidence) {
      for (const [field, expected] of Object.entries(budget.usageEvidence)) {
        const actual = observed.usageEvidence[field];
        if (actual !== expected) failures.push({ flow, metric: `usageEvidence:${field}`, budget: expected, observed: actual, exact: true });
      }
    }
    const excludedRoutes = new Set(budget.responseByteExcludedRoutes ?? []);
    const measuredRoutes = Object.keys(observed.routes ?? {}).filter(route => !excludedRoutes.has(route));
    const byteMetrics = Object.keys(budget.bytes ?? {});
    if (byteMetrics.some(metric => {
      const field = responseByteField(metric);
      if (!isByteCount(budget.bytes[metric])) throw new Error(`Invalid ${flow} ${metric} budget`);
      return (!excludedRoutes.size && !isByteCount(observed.bytes?.[metric])) ||
        measuredRoutes.some(route => !isByteCount(observed.routeBytes?.[route]?.[field]));
    })) {
      notRun.push(flow);
      continue;
    }
    const compare = (metric, actual = 0, allowed = 0) => {
      if (actual > allowed) failures.push({ flow, metric, budget: allowed, observed: actual });
      else if (actual < allowed) decreases.push({ flow, metric, budget: allowed, observed: actual });
    };
    for (const total of TOTALS) compare(total, observed[total], budget[total]);
    for (const group of COUNT_GROUPS) {
      if (group === 'repeatReadsAfterSocket' && !budget[group]) continue;
      for (const key of new Set([...Object.keys(budget[group] ?? {}), ...Object.keys(observed[group] ?? {})])) {
        const identifiedRereads = group === 'routes' && key === howYouWorkEvidenceRoute
          && budget.usageEvidence?.retainedMismatches === 0 && observed.usageEvidence?.retainedMismatches === 0
          ? observed.usageEvidence.rereadRequests : 0;
        compare(`${group}:${key}`, (observed[group]?.[key] ?? 0) - identifiedRereads, budget[group]?.[key]);
      }
    }
    for (const metric of byteMetrics) {
      const field = responseByteField(metric);
      const actual = excludedRoutes.size
        ? measuredRoutes.reduce((sum, route) => sum + observed.routeBytes[route][field], 0) : observed.bytes[metric];
      compare(`bytes:${metric}`, actual, budget.bytes[metric]);
      for (const route of new Set([...Object.keys(budget.routeBytes ?? {}), ...measuredRoutes])) {
        const allowed = budget.routeBytes?.[route]?.[field];
        if (allowed !== null) compare(`routeBytes:${route}:${field}`, observed.routeBytes?.[route]?.[field], allowed);
      }
    }
    if (budget.usageEvidence && !observed.usageEvidence) notRun.push(flow);
  }
  return { ok: failures.length === 0 && notRun.length === 0, failures, decreases, notRun };
}

export function formatCensusBudgetBreach({ flow, metric, observed, budget, exact }, commitRange) {
  if (exact) return `${commitRange ? `RED ${commitRange}` : 'SHAPE MISMATCH'} ${flow} ${metric}: ${observed} != ${budget}`;
  return commitRange
    ? `RED ${commitRange} ${flow} ${metric}: ${observed} > ${budget} (+${observed - budget})`
    : `OVER BUDGET ${flow} ${metric}: ${observed} > ${budget}`;
}

export function budgetsFromRuns(runs, bed, byteMetrics = [], wasteMetrics = []) {
  if (wasteMetrics.some(group => group !== 'repeatReadsAfterSocket')) throw new Error('Unknown request waste metric');
  const flows = {};
  for (const run of runs) {
    for (const [flow, observed] of Object.entries(run.flows ?? {})) {
      if (observed.status !== 'ok') continue;
      const budget = flows[flow] ??= { routes: {}, socket: {} };
      for (const total of TOTALS) budget[total] = Math.max(budget[total] ?? 0, observed[total] ?? 0);
      for (const group of ['routes', 'socket', ...wasteMetrics]) {
        if (wasteMetrics.includes(group) && !observed[group]) throw new Error(`Missing ${flow} ${group} measurement`);
        budget[group] ??= {};
        for (const [key, value] of Object.entries(observed[group] ?? {})) budget[group][key] = Math.max(budget[group][key] ?? 0, value);
      }
      for (const metric of byteMetrics) {
        const field = responseByteField(metric);
        const total = observed.bytes?.[metric];
        if (!isByteCount(total)) throw new Error(`Missing ${flow} ${metric} measurement`);
        budget.bytes ??= {};
        budget.bytes[metric] = Math.max(budget.bytes[metric] ?? 0, total);
        budget.routeBytes ??= {};
        for (const route of Object.keys(observed.routes ?? {})) {
          const value = observed.routeBytes?.[route]?.[field];
          if (!isByteCount(value)) throw new Error(`Missing ${flow} ${route} ${field} measurement`);
          const row = budget.routeBytes[route] ??= {};
          row[field] = Math.max(row[field] ?? 0, value);
        }
      }
    }
  }
  return { bed, basis: `max over ${runs.length} measured run(s)`, flows };
}

// ---- live driver -----------------------------------------------------------

const SHORT_PROMPT = 'Reply with the single word: ok';
const LONG_PROMPT = 'Write the integers from 1 to 400 separated by single spaces, nothing else.';
// The fake Claude's long-stream prompt: `lsl <rounds> <deltas> <deltaMs>` streams that many text deltas, so bytes per delta are known.
const STREAM_PROMPT = 'lsl 1 200 30';
// A Session row a person can press: drawn, in view and not covered.
const FIRST_SESSION = `[...document.querySelectorAll('[data-testid^="session-list-item-"]')].some(e => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.width > 0 && r.height > 0 && !!top && e.contains(top); })`;
const FIRST_ROW = `[...document.querySelectorAll('[data-testid^="transcript-item-"]')].some(e => e.getClientRects().length > 0)`;

async function attach(cdpEndpoint, pageId, { attribution = false, serverOrigin } = {}) {
  const { connectPage } = await import('./cdp.mjs');
  const cdp = await connectPage(cdpEndpoint, pageId);
  await cdp.send('Network.enable');
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  // The PERF capture's React/long-task probe. React must see the hook before its
  // renderer initializes, so it is counted from the next document load on.
  const probe = `globalThis.__HAPPIER_PERF_CAPTURE_MODE__ = 'counts'; globalThis.__HAPPIER_PERF_DIAGNOSTICS__ = ${attribution};\n`
    + await readFile(new URL('./browser-probe.js', import.meta.url), 'utf8');
  const probeScript = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: probe });
  const originFlag = `globalThis.__HAPPIER_PERF_REQUEST_ORIGIN__ = ${JSON.stringify(serverOrigin)}`;
  const originScript = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: originFlag });
  await evaluate(cdp, originFlag);
  // A background tab is a hidden runtime: the app idles it and refuses Home
  // probes, so every count would describe a different program. Keep it in front.
  await cdp.send('Page.bringToFront');
  return { cdp, async clearScripts() {
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: probeScript.identifier });
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: originScript.identifier });
    await evaluate(cdp, `if (globalThis.__HAPPIER_PERF_REQUEST_ORIGIN__ === ${JSON.stringify(serverOrigin)}) delete globalThis.__HAPPIER_PERF_REQUEST_ORIGIN__`);
  } };
}

// Throughput/latency presets (WebPageTest connectivity profiles), applied through
// Chrome's network emulation to HTTP and WebSocket traffic alike.
export const THROTTLE_PROFILES = Object.freeze({
  '3gslow': { latency: 400, downloadThroughput: 400_000 / 8, uploadThroughput: 400_000 / 8 },
  '3g': { latency: 300, downloadThroughput: 1_600_000 / 8, uploadThroughput: 768_000 / 8 },
  '4g': { latency: 170, downloadThroughput: 9_000_000 / 8, uploadThroughput: 9_000_000 / 8 },
  // Chrome DevTools "Slow 4G" preset (its former "Fast 3G"): 1.44 Mbit/s down, 675 kbit/s up, 562.5 ms.
  slow4g: { latency: 562.5, downloadThroughput: 1_600_000 / 8 * 0.9, uploadThroughput: 750_000 / 8 * 0.9 },
});

// Byte weight of each field path in a JSON body (array items merged as `[]`),
// two levels below the top. Only field names and sizes are kept; values and
// id-like map keys (`:id`) are not.
export function jsonFieldWeights(value, depth = 3, prefix = '', out = {}) {
  const add = (path, item) => { out[path] = (out[path] ?? 0) + JSON.stringify(item ?? null).length; };
  if (Array.isArray(value)) { for (const item of value) jsonFieldWeights(item, depth, `${prefix}[]`, out); return out; }
  if (!value || typeof value !== 'object' || depth === 0) return out;
  for (const [rawKey, item] of Object.entries(value)) {
    const key = rawKey.length >= 16 && /\d/.test(rawKey) || /^[0-9a-f-]{20,}$/i.test(rawKey) ? ':id' : rawKey;
    const path = prefix ? `${prefix}.${key}` : key;
    add(path, item);
    jsonFieldWeights(item, depth - 1, path, out);
  }
  return out;
}

const hashBody = async body => {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
};

function sessionOrdinal(window, id) {
  const ordinals = window.sessionOrdinals;
  if (!ordinals.has(id)) ordinals.set(id, ordinals.size + 1);
  return ordinals.get(id);
}

const hasSessionId = value => typeof value === 'string' && value.length > 0;
const isSequenceNumber = value => Number.isSafeInteger(value) && value >= 0;

function projectSessionReadBatch(window, endpoint, postData) {
  let input;
  try { input = JSON.parse(postData); } catch { return {}; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};

  // These are observed request fields. Defaults and admission belong to Home.
  const { sessionIds, messageAfterSeqs, underSessionId } = input;
  const observed = {};
  if (Array.isArray(sessionIds) && sessionIds.every(hasSessionId)) {
    const hasFrontiers = Array.isArray(messageAfterSeqs) && messageAfterSeqs.length === sessionIds.length && messageAfterSeqs.every(isSequenceNumber);
    observed.sessions = sessionIds.map((id, index) => ({ ordinal: sessionOrdinal(window, id),
      ...(hasFrontiers ? { afterSeq: messageAfterSeqs[index] } : {}) }));
  }
  const projection = {};
  const mode = endpoint.searchParams.get('projection');
  if (mode === 'owner-metadata' || mode === 'runtime-snapshot') projection.mode = mode;
  if (endpoint.searchParams.get('initialTranscript') === 'main') projection.initialTranscript = true;
  if (typeof input.includeSnapshot === 'boolean') projection.snapshot = input.includeSnapshot;
  if (typeof input.includeTurns === 'boolean') projection.turns = input.includeTurns;
  if (typeof input.includeMessages === 'boolean') projection.messages = input.includeMessages;
  if (input.latestMessageOnly === true) projection.latestMessageOnly = true;
  if (input.accessProjectionVersion === 1) projection.accessProjectionVersion = 1;
  if (hasSessionId(underSessionId)) projection.underSessionOrdinal = sessionOrdinal(window, underSessionId);
  if (Object.keys(projection).length) observed.projection = projection;
  return observed;
}

function projectSessionUpdate(window, payload, { event, type }) {
  const idField = sessionUpdateIdFields.get(type);
  if (event !== 'update' || !idField) return undefined;
  // The Socket.IO classifier has already recognized and parsed this update event.
  let update;
  try { update = JSON.parse(payload.slice(payload.indexOf('[')))[1]; } catch { return undefined; }
  const body = update?.body ?? update;
  const id = body?.[idField];
  if (!hasSessionId(id)) return undefined;
  const messageSeq = type === 'new-message' || type === 'message-updated' ? body.message?.seq : undefined;
  return { type, ordinal: sessionOrdinal(window, id), eventOrder: ++window.sessionEventOrder,
    ...(isSequenceNumber(messageSeq) ? { messageSeq } : {}) };
}

export function createCensusRecorder(cdp, serverOrigin, { shapes = false, includeRequests = false, sqlHeader, observedOrigins } = {}) {
  const mounted = Boolean(observedOrigins);
  const responseStatus = trackNetworkResponseStatus(cdp);
  let phase = 'action';
  let window = null, lastRequestAt = Date.now();
  const inflight = new Map(), push = new Map();
  let untagged = 0;
  cdp.on('Network.webSocketCreated', ({ requestId, url }) => {
    try {
      const endpoint = new URL(url);
      const origin = endpoint.origin.replace(/^ws/u, 'http');
      if (origin === serverOrigin && endpoint.pathname.startsWith('/v1/updates')) push.set(requestId, {});
    } catch { /* The browser may observe unrelated transports. */ }
  });
  cdp.on('Network.webSocketHandshakeResponseReceived', ({ requestId, timestamp, response }) => {
    if (!push.has(requestId) || response.status !== 101) return;
    const active = { process: 'ui', openedAt: timestamp };
    push.set(requestId, active);
    window?.pushWindows.push(active);
  });
  cdp.on('Network.webSocketClosed', ({ requestId, timestamp }) => {
    const active = push.get(requestId);
    if (active) active.closedAt = timestamp;
    push.delete(requestId);
  });
  const assetTypes = new Set(['Script', 'Stylesheet', 'Font', 'Image', 'Media', 'Manifest', 'TextTrack']);
  const isServer = (url, type) => {
    try {
      const { origin, pathname } = new URL(url);
      if (mounted) return observedOrigins.has(origin) && !assetTypes.has(type);
      if (/^\/v\d+\//.test(pathname) && !pathname.endsWith('.bundle')) return true;
      return origin === serverOrigin && !assetTypes.has(type);
    } catch { return false; }
  };
  // Engine.IO long-polling carries socket traffic; its bodies are not responses worth hashing.
  const isPolling = url => { try { return new URL(url).pathname.startsWith('/v1/updates'); } catch { return false; } };
  const settleSessionReadBatch = (entry, outcome) => {
    const batch = entry?.row[sessionCensusEvidence];
    if (!batch || entry.window !== window) return;
    batch.outcome = outcome;
    batch.settledOrder = ++window.sessionEventOrder;
  };
  cdp.on('Network.requestWillBeSent', event => {
    const { method, url, postData } = event.request;
    if (!window) return;
    if (mounted && event.redirectResponse) {
      const prior = inflight.get(event.requestId);
      if (prior) {
        prior.row.status = event.redirectResponse.status;
        prior.row.durationMs = (event.timestamp - prior.row.timestamp) * 1000;
        settleSessionReadBatch(prior, 'completed');
        inflight.delete(event.requestId);
      }
    }
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    const observedOrigin = mounted ? observedOrigins.get(new URL(url).origin) : undefined;
    if (mounted && !observedOrigin) return;
    const kind = method === 'OPTIONS' || event.type === 'Preflight' ? 'preflight' : isServer(url, event.type) ? 'request' : 'asset';
    if (kind !== 'asset') lastRequestAt = Date.now();
    const requestBytes = postData === undefined ? event.request.hasPostData ? null : 0 : Buffer.byteLength(postData);
    const row = { method, url, timestamp: event.timestamp, requestBytes, cached: false };
    if (Number.isFinite(event.wallTime)) window.epochOffset = event.wallTime * 1000 - event.timestamp * 1000;
    if (kind === 'request') {
      const header = !mounted || observedOrigin === 'home'
        ? Object.entries(event.request.headers ?? {}).find(([name]) => name.toLowerCase() === REQUEST_ORIGIN_HEADER)?.[1] : undefined;
      row.origin = readRequestOrigin(header);
      row.process = 'ui';
      if (mounted && observedOrigin !== 'home') row.external = true;
      row.phase = phase;
      row.initiator = event.initiator?.type;
      if (includeRequests) row.initiatorStack = event.initiator?.stack?.callFrames?.map(frame =>
        `${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`);
      const identityHeaders = Object.entries(event.request.headers ?? {})
        .map(([name, value]) => [name.toLowerCase(), value])
        .filter(([name]) => name !== REQUEST_ORIGIN_HEADER).sort(([a], [b]) => a.localeCompare(b));
      row.fingerprint = event.request.hasPostData && postData === undefined
        ? undefined : requestFingerprint(event.request, window.salt, identityHeaders);
      const postRoute = method === 'POST' ? censusRouteKey(method, url) : undefined;
      const isSessionReadBatch = postRoute === sessionReadBatchRoute;
      row.readOnly = !isPolling(url) && (readOnlyMethods.has(method) || isSessionReadBatch ||
        (postRoute !== undefined && /^POST \/v1\/(?:machines\/read-batch|artifacts\/read)$/u.test(postRoute)));
      let projectPostData;
      if (window.flow === 'usageHowYouWork' && postRoute === howYouWorkEvidenceRoute) {
        projectPostData = body => { row.usageEvidence = summarizeHowYouWorkEvidenceRequest(body); };
      } else if (includeRequests && isSessionReadBatch && !row.external) {
        const endpoint = new URL(url);
        if (endpoint.origin === serverOrigin) {
          const capture = window;
          const batch = row[sessionCensusEvidence] = { eventOrder: ++capture.sessionEventOrder, outcome: 'pending' };
          projectPostData = body => Object.assign(batch, projectSessionReadBatch(capture, endpoint, body));
        }
      }
      if (projectPostData) {
        if (postData !== undefined) projectPostData(postData);
        else if (event.request.hasPostData) {
          window.pending.push(cdp.send('Network.getRequestPostData', { requestId: event.requestId })
            .then(({ postData }) => projectPostData(postData))
            .catch(() => {}));
        }
      }
      if (!row.origin?.callSite && (includeRequests || (untagged++ & 15) === 0)) {
        const callSite = event.initiator?.stack?.callFrames?.map(frame =>
          compactRequestOriginFrame(`${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`)).find(Boolean);
        if (callSite) row.origin = { process: 'ui', owner: 'unattributed', purpose: 'unattributed', ...row.origin, callSite };
      }
    }
    responseStatus.track(event.requestId, row);
    inflight.set(event.requestId, { kind, row, window });
    const group = kind === 'request' ? 'requests' : kind === 'preflight' ? 'preflights' : 'assets';
    window[group].push(row);
    if (observedOrigin) window.originCounts[observedOrigin][group]++;
  });
  cdp.on('Network.responseReceived', event => {
    const entry = inflight.get(event.requestId);
    if (!entry) return;
    entry.row.status = event.response.status;
    if (entry.kind === 'request' && new URL(entry.row.url).origin === serverOrigin) {
      entry.row.requestId = readCaptureRequestId(Object.entries(event.response.headers ?? {})
        .find(([name]) => name.toLowerCase() === 'x-request-id')?.[1]);
    }
    if (sqlHeader && entry.kind === 'request' && new URL(entry.row.url).origin === serverOrigin) {
      const value = Object.entries(event.response.headers ?? {}).find(([name]) => name.toLowerCase() === sqlHeader)?.[1];
      // The Home header counts physical SQL separately from ORM calls and transactions.
      const count = typeof value === 'string' ? /^(?:orm=\d+;sql=(\d+);tx=\d+|(\d+))$/u.exec(value) : null;
      const statements = Number(count?.[1] ?? count?.[2]);
      if (isByteCount(statements)) entry.row.sqlStatements = statements;
    }
    entry.row.cached = Boolean(event.response.fromDiskCache || event.response.fromServiceWorker || event.response.fromPrefetchCache);
    const length = Object.entries(event.response.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-length')?.[1];
    if (!entry.row.cached && typeof length === 'string' && /^\d+$/u.test(length) && isByteCount(Number(length))) entry.bodyLength = Number(length);
  });
  cdp.on('Network.dataReceived', event => {
    const entry = inflight.get(event.requestId);
    if (entry) {
      entry.decodedBytes = (entry.decodedBytes ?? 0) + event.dataLength;
      if (event.encodedDataLength > 0) entry.bodyWireBytes = (entry.bodyWireBytes ?? 0) + event.encodedDataLength;
    }
  });
  cdp.on('Network.loadingFinished', event => {
    const entry = inflight.get(event.requestId);
    if (!entry) return;
    inflight.delete(event.requestId);
    settleSessionReadBatch(entry, 'completed');
    entry.row.encodedBytes = event.encodedDataLength;
    entry.row.durationMs = (event.timestamp - entry.row.timestamp) * 1000;
    entry.row.decodedBytes = entry.decodedBytes;
    entry.row.responseBodyWireBytes = entry.bodyLength ?? entry.bodyWireBytes;
    if (entry.kind !== 'request' || isPolling(entry.row.url)) return;
    // Only a digest of the body is kept, to recognise a response repeated within the flow.
    entry.window.pending.push(cdp.send('Network.getResponseBody', { requestId: event.requestId })
      .then(async ({ body, base64Encoded }) => {
        const raw = base64Encoded ? Buffer.from(body, 'base64') : body;
        entry.row.bodyHash = await hashBody(raw);
        if (shapes && !base64Encoded) { try { entry.row.fieldWeights = jsonFieldWeights(JSON.parse(body)); } catch {} }
      })
      .catch(() => {}));
  });
  cdp.on('Network.loadingFailed', event => {
    settleSessionReadBatch(inflight.get(event.requestId), event.canceled ? 'aborted' : 'failed');
    inflight.delete(event.requestId);
  });
  for (const [method, direction] of [['Network.webSocketFrameReceived', 'received'], ['Network.webSocketFrameSent', 'sent']]) {
    cdp.on(method, event => {
      if (!window || (mounted && push.get(event.requestId)?.openedAt === undefined)) return;
      const frame = { direction, timestamp: event.timestamp, phase, opcode: event.response.opcode, payload: event.response.payloadData };
      if (includeRequests && direction === 'received' && push.has(event.requestId)) {
        const classification = socketFrameClassification(frame.payload ?? '', frame.opcode ?? 1);
        frame[sessionCensusEvidence] = { classification, update: projectSessionUpdate(window, frame.payload, classification) };
      }
      if (shapes && frame.opcode === 1 && frame.payload.length >= 512) {
        try { frame.fieldWeights = jsonFieldWeights(JSON.parse(frame.payload.slice(frame.payload.indexOf('[')))[1]); } catch {}
      }
      window.frames.push(frame);
    });
  }
  return {
    async start(flow = window?.flow) {
      phase = 'action';
      window = { flow, salt: randomBytes(16), requests: [], preflights: [], assets: [], frames: [], pending: [],
        pushWindows: [...push.values()].filter(active => active.openedAt !== undefined), startMs: performance.now(), wallStartMs: Date.now() }; lastRequestAt = Date.now();
      if (includeRequests) {
        window.sessionOrdinals = new Map();
        window.sessionEventOrder = 0;
      }
      if (mounted) {
        window.originCounts = Object.fromEntries([...observedOrigins.values()].map(name => [name, { requests: 0, preflights: 0, assets: 0 }]));
      } else {
        await evaluate(cdp, 'globalThis.__happierPerfProbe?.reset()');
      }
      window.includeRequests = includeRequests;
    },
    setPhase(value) { phase = value; },
    setRevisedUsageSessionIds(ids) { window.revisedUsageSessionIds = ids; },
    // A document load replaces the page, so its probe starts counting at the new document.
    async stop(collectFlow, privateRouteKey) {
      const done = window; window = null;
      const windowMs = Math.floor(performance.now() - done.startMs);
      const endMs = Date.now();
      if (mounted) {
        for (const [id, entry] of inflight) if (entry.window === done) inflight.delete(id);
      }
      await Promise.all(done.pending);
      const probe = mounted ? null : await evaluate(cdp, 'globalThis.__happierPerfProbe ? (({ commits, renders, components, longTasks, diagnostics }) => ({ commits, renders, components, longTasks, diagnostics: diagnostics && { updateRoots: diagnostics.updateRoots } }))(globalThis.__happierPerfProbe.collect()) : null').catch(() => null);
      let joined;
      if (collectFlow) {
        const startMs = done.wallStartMs;
        const homeRows = mounted ? done.requests.filter(row => !row.external) : [];
        const browserEvidence = mounted ? {
          requestIds: new Set(homeRows.map(row => row.requestId).filter(Boolean)),
          hasUncorrelatedRequests: homeRows.some(row => !row.requestId),
        } : undefined;
        joined = await collectFlow(done.flow, { startMs, endMs }, browserEvidence);
      }
      for (const rows of [done.requests, done.preflights, done.assets]) {
        for (const row of rows) {
          if (row.durationMs === undefined) continue;
          const { wireStatus, emptyBody } = responseStatus.resolve(row);
          if (wireStatus !== undefined) row.wireStatus = wireStatus;
          if (row.encodedBytes !== undefined && emptyBody) row.decodedBytes = row.responseBodyWireBytes = 0;
          if ((wireStatus ?? row.status) === 304) {
            delete row.bodyHash;
            delete row.fieldWeights;
          }
        }
      }
      responseStatus.clearCompleted();
      if (joined || (mounted && done.epochOffset !== undefined)) {
        const epochOffset = done.epochOffset ?? (mounted ? NaN : 0);
        for (const row of [...done.requests, ...done.frames]) row.timestamp = row.timestamp * 1000 + epochOffset;
        done.pushWindows = done.pushWindows.map(push => ({ ...push, openedAt: push.openedAt * 1000 + epochOffset,
          ...(push.closedAt === undefined ? {} : { closedAt: push.closedAt * 1000 + epochOffset }) }));
      }
      if (joined) {
        done.requests.push(...joined.requests);
        done.rpcCalls = joined.rpcCalls;
      }
      if (mounted) return {
        ...projectCensusObservation(done.flow, { ...done, windowMs, wholeFlow: true, includeRequestIds: false, routeKey: privateRouteKey() }),
        uiWebSocket: done.pushWindows.length ? 'observed' : 'unobserved', observedOrigins: done.originCounts,
      };
      if (!probe) throw new Error('browser probe unavailable: reload the page after attaching');
      return { ...summarizeCensusFlow({ ...done, probe, wholeFlow: Boolean(joined) }), windowMs,
        ...(joined ? { serverTimeline: joined.serverTimeline, daemonTimeline: joined.daemonTimeline, wholeFlow: joined.wholeFlow } : {}) };
    },
    async quiet(quietMs, maxMs, { drain = false } = {}) {
      const isQuiet = () => Date.now() - lastRequestAt >= quietMs
        && (!drain || ![...inflight.values()].some(entry => entry.kind !== 'asset' && !isPolling(entry.row.url)));
      const t0 = Date.now();
      while (!isQuiet() && Date.now() - t0 < maxMs) await delay(250);
      return isQuiet();
    },
  };
}

const evaluate = async (cdp, expression) => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
// Retained surfaces keep hidden copies of a test id; act on the visible one.
const matchingVisibleElement = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length > 0)`;
const visibleElement = testId => matchingVisibleElement(`[data-testid="${testId}"]`);
const visible = testId => `!!(${visibleElement(testId)})`;

// A second animation frame gives qualifying content a paint opportunity.
const paintMark = (predicate, maxMs) => `new Promise(resolve => {
  let visibleInPreviousFrame = false;
  const timer = setTimeout(() => resolve(null), ${maxMs});
  const deadline = performance.now() + ${maxMs};
  function frame() {
    if (performance.now() >= deadline) return;
    const visible = Boolean(${predicate});
    if (visible && visibleInPreviousFrame) {
      clearTimeout(timer);
      resolve(performance.now());
      return;
    }
    visibleInPreviousFrame = visible;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})`;

async function waitForPaint(cdp, expression, maxMs) {
  const response = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true },
    { timeout: maxMs + 30000 });
  return response.result?.value ?? null;
}

async function waitFor(cdp, expression, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) { if (await evaluate(cdp, expression).catch(() => false)) return Date.now() - t0; await delay(250); }
  return null;
}

async function clickTestId(cdp, testId) {
  const box = await evaluate(cdp, `(() => { const e = ${visibleElement(testId)}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!box) throw new Error(`missing ${testId}`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

async function send(cdp, text) {
  const focused = await evaluate(cdp, `(() => { const root = ${visibleElement('session-composer-input')}; const e = root?.matches('textarea,input,[contenteditable]') ? root : root?.querySelector('textarea,input,[contenteditable]'); if (!e) return false; e.focus(); return document.activeElement === e; })()`);
  if (!focused) throw new Error('composer input not focusable');
  await cdp.send('Input.insertText', { text });
  await delay(200);
  for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
}

// Headless Chromium keeps a background tab `visible`, so hiding is the page's own visibility
// override plus a visibilitychange event (the method P03-FOREGROUND/REOPEN used).
const setHidden = (cdp, hidden) => evaluate(cdp, `(() => { const h = ${hidden}; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); return document.visibilityState; })()`);

const push = (cdp, path) => evaluate(cdp, `(() => { history.pushState({}, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate', { state: {} })); return true; })()`);

export async function runLive(options) {
  const { cdp, clearScripts } = await attach(options.cdp, options['page-id'], {
    attribution: Boolean(options.attribution), serverOrigin: new URL(options.server).origin,
  });
  try {
    return await runAttached(options, cdp);
  } finally {
    try { await clearScripts(); } finally { cdp.close(); }
  }
}

async function runAttached(options, cdp) {
  const rec = createCensusRecorder(cdp, new URL(options.server).origin, { shapes: Boolean(options.shapes), includeRequests: options.requests === true, sqlHeader: parseSqlHeader(options['sql-header']) });
  if (options.throttle) {
    const profile = THROTTLE_PROFILES[options.throttle];
    if (!profile) throw new Error(`--throttle must be one of ${Object.keys(THROTTLE_PROFILES).join(', ')}`);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...profile });
  }
  const flows = {};
  const selected = options.flows ? options.flows.split(',') : browserJourneyNames.filter(name => !journeys[name].browser.definition);
  const definitions = selected.filter(name => journeys[name].browser.definition);
  const quietMs = Number(options['quiet-ms'] ?? 3000), maxMs = Number(options['max-ms'] ?? 60000);
  const appUrl = `${options.ui.replace(/\/$/, '')}/?server=${encodeURIComponent(options.server)}&happier_hmr=0`;
  const measure = async (flow, action) => {
    if (!selected.includes(flow)) return;
    process.stderr.write(`${flow} ... `);
    await cdp.send('Page.bringToFront');
    try {
      if (options.beginFlow) await options.beginFlow();
      await rec.start(flow);
      const detail = await action();
      if (await evaluate(cdp, 'document.visibilityState') !== 'visible') throw new Error('page was hidden during the flow');
      flows[flow] = { status: 'ok', ...(await rec.stop(options.collectFlow)), ...detail };
      console.error(`requests ${flows[flow].requests}, socket events ${flows[flow].socketEvents}, snapshot reads ${flows[flow].snapshotReads}, commits ${flows[flow].commits}, renders ${flows[flow].renders}, blocked ${flows[flow].blockedMs} ms`);
      for (const [route, count] of Object.entries(flows[flow].repeatReadsAfterSocket)) {
        console.error(`  Repeated after socket event: ${route} ×${count}`);
      }
    } catch (error) {
      const partial = await rec.stop(options.collectFlow).catch(() => ({}));
      flows[flow] = { status: 'failed', reason: String(error.message).slice(0, 120), ...partial };
      console.error(`FAILED (${flows[flow].reason})`);
    }
  };
  const settle = async (options) => {
    rec.setPhase('settle');
    return { quiet: await rec.quiet(quietMs, maxMs, options) };
  };
  const bootMs = Number(options['boot-ms'] ?? 600000);
  // The frame can stand long before the Sessions, so a measured load needs a Home with a Session and ends at its first usable row.
  const load = async (requireSessionRow = true) => {
    if (requireSessionRow && !options.session) throw new Error('--session is required: the frame alone is not an opened Home');
    const t0 = Date.now();
    await cdp.send('Page.navigate', { url: appUrl });
    if (await waitFor(cdp, `${visible('app-rail')} || ${visible('app-shell-column:sessions')}`, bootMs) === null) throw new Error('app shell did not render');
    const readyMs = Date.now() - t0;
    if (!requireSessionRow) {
      if (options.session) await waitFor(cdp, FIRST_SESSION, maxMs);
      return settle();
    }
    const painted = await waitForPaint(cdp, paintMark(FIRST_SESSION, maxMs), maxMs);
    if (painted === null) throw new Error('first usable Session row did not render');
    const firstSessionMs = Date.now() - t0;
    const navigationStartMs = await evaluate(cdp, 'performance.timeOrigin');
    return { readyMs, firstSessionMs, adeSample: { navigationStartMs, firstSessionRowPaintMs: navigationStartMs + painted }, ...(await settle()) };
  };
  const turnEnd = async (maxTurnMs, answer) => {
    const started = await waitFor(cdp, visible('agent-input-abort'), 30000);
    if (started === null) throw new Error('turn did not start and finish');
    const ended = await waitFor(cdp, `!${visible('agent-input-abort')}${answer ? ` && (${answer})` : ''}`, maxTurnMs);
    if (ended === null) throw new Error(answer ? 'turn did not finish with a new answer row' : 'turn did not start and finish');
    await delay(3000);
    return { startMs: started, ...(await settle()) };
  };

  const prepare = async action => {
    await rec.start();
    await action();
    await rec.stop();
  };
  // The React probe must be installed before the renderer starts. A named
  // in-app flow needs an authenticated Home load outside its measured window.
  if (selected.length > definitions.length && !['cold', 'revisit', 'sessionReload'].some(flow => selected.includes(flow))) await prepare(() => load(false));
  await measure('cold', async () => {
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.clearBrowserCache');
    try { return await load(); } finally { await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }); }
  });
  await measure('revisit', () => load());
  await measure('idle60', async () => { await push(cdp, '/'); await delay(60000); return {}; });
  const waitForRouteReadiness = async browser => {
    if (!browser.readiness) return {};
    const readyMs = await waitFor(cdp, `[...document.querySelectorAll(${JSON.stringify(browser.readiness)})].some(e => e.getClientRects().length > 0)`, maxMs);
    if (readyMs === null) throw new Error('flow readiness element did not render');
    return { readyMs };
  };
  const measureRoutes = async home => {
    for (const [flow, { browser }] of Object.entries(journeys)) {
      const path = browserJourneyPath(browser, options);
      if (!path || browser.operation || (browser.path === '/') !== home) continue;
      await measure(flow, async () => {
        await push(cdp, path);
        return { ...(await waitForRouteReadiness(browser)), ...(await settle()) };
      });
    }
  };
  await measureRoutes(false);
  // Open a Session: time to the composer and to the first visible transcript row.
  const openSession = async (id, requireTranscript = true) => {
    const t0 = Date.now();
    await push(cdp, `/session/${id}`);
    const readyMs = await waitFor(cdp, visible('session-composer-input'), 180000);
    if (readyMs === null) throw new Error('composer did not render');
    const rowMs = await waitFor(cdp, FIRST_ROW, 180000);
    if (rowMs === null && requireTranscript) throw new Error('first transcript row did not render');
    return { readyMs, ...(rowMs === null ? {} : { firstRowMs: Date.now() - t0 }), ...(await settle()) };
  };
  if (options['session-short']) await measure('sessionShort', () => openSession(options['session-short']));
  if (options.session) {
    // The browser reloads with this Session open: up to the first message a person can read.
    await measure('sessionReload', async () => {
      const t0 = Date.now(), url = new URL(appUrl);
      url.pathname = `${url.pathname.replace(/\/$/, '')}/session/${options.session}`;
      await cdp.send('Page.navigate', { url: url.href });
      if (await waitFor(cdp, visible('session-composer-input'), bootMs) === null) throw new Error('composer did not render');
      const readyMs = Date.now() - t0;
      const rowMs = await waitFor(cdp, FIRST_ROW, 180000);
      if (rowMs === null) throw new Error('first transcript row did not render');
      return { readyMs, firstRowMs: Date.now() - t0, ...(await settle()) };
    });
    await measure('session', () => openSession(options.session));
    if (!selected.includes('session') && (selected.includes('scrollBack') || selected.includes('switch'))) {
      await prepare(() => openSession(options.session, false));
    }
    // Scroll back through the open transcript: 20 wheel steps up at the transcript's centre.
    await measure('scrollBack', async () => {
      const box = await evaluate(cdp, `(() => { const e = ${visibleElement('session-composer-input')}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: Math.max(40, r.y - 300) }; })()`);
      if (!box) throw new Error('no open transcript');
      for (let step = 0; step < 20; step++) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -1200 });
        await delay(300);
      }
      return settle();
    });
  }
  if (options.session && options['session-2']) {
    // Switch to a second Session and back to the first (both opened before).
    await measure('switch', async () => {
      for (const id of [options['session-2'], options.session]) {
        await push(cdp, `/session/${id}`);
        if (await waitFor(cdp, visible('session-composer-input'), 180000) === null) throw new Error('composer did not render');
        if (await waitFor(cdp, FIRST_ROW, 180000) === null) throw new Error('first transcript row did not render');
        await rec.quiet(quietMs, maxMs);
      }
      return {};
    });
  }
  await measureRoutes(true);
  if (options.session) {
    const onSession = async () => {
      await push(cdp, `/session/${options.session}`);
      if (await waitFor(cdp, visible('session-composer-input'), 180000) === null) throw new Error('composer did not render');
      await rec.quiet(quietMs, maxMs);
    };
    if (['turn', 'stream', 'stop', 'sendAfterStop'].some(flow => selected.includes(flow))) await onSession().catch(() => {});
    const newAnswer = async prompt => {
      // The web transcript marks committed prose with its message identity.
      const passages = `[...document.querySelectorAll('[data-happier-transcript-passage]')]`;
      const before = await evaluate(cdp, `${passages}.map(e => e.dataset.happierTranscriptPassage)`);
      return `${passages}.some(e => e.getClientRects().length > 0
        && !${JSON.stringify(before)}.includes(e.dataset.happierTranscriptPassage)
        && e.innerText.trim() && e.innerText.trim() !== ${JSON.stringify(prompt)})`;
    };
    const shortTurn = async () => {
      const answer = await newAnswer(SHORT_PROMPT);
      await send(cdp, SHORT_PROMPT);
      return turnEnd(180000, answer);
    };
    await measure('turn', shortTurn);
    // Streaming: a known number of text deltas, the time to the first streamed text and the bytes per delta.
    await measure('stream', async () => {
      const prompt = String(options['stream-prompt'] ?? STREAM_PROMPT);
      const deltas = Number(/lsl\s+(\d+)\s+(\d+)/.exec(prompt)?.slice(1).reduce((a, b) => a * b, 1) ?? 0);
      const answer = await newAnswer(prompt);
      // Text still streaming has no message identity yet, but its row wasn't there before.
      const rows = `[...document.querySelectorAll('[data-testid^="transcript-item-"]')]`;
      const before = await evaluate(cdp, `${rows}.map(e => e.dataset.testid)`);
      const t0 = Date.now();
      await send(cdp, prompt);
      const firstTextMs = await waitFor(cdp, `${rows}.some(e => !${JSON.stringify(before)}.includes(e.dataset.testid)
        && e.innerText.includes('item 0.0'))`, 120000);
      if (firstTextMs === null) throw new Error('stream text mark did not render');
      return { deltas, firstTextMs: Date.now() - t0, ...(await turnEnd(300000, answer)) };
    });
    await measure('stop', async () => {
      await send(cdp, LONG_PROMPT);
      if (await waitFor(cdp, visible('agent-input-abort'), 30000) === null) throw new Error('turn did not start');
      await delay(1500);
      const clickedAt = Date.now();
      await clickTestId(cdp, 'agent-input-abort');
      const stopped = await waitFor(cdp, `!${visible('agent-input-abort')}`, 60000);
      if (stopped === null) throw new Error('stop did not end the turn');
      await delay(3000);
      return { stopMs: Date.now() - clickedAt - 3000, ...(await settle()) };
    });
    await measure('sendAfterStop', shortTurn);
  }
  const idleMs = Number(options['idle-ms'] ?? controlledIdleWindowMs);
  for (const [flow, { browser }] of Object.entries(journeys)) {
    if (browser?.operation !== 'idleVisible') continue;
    await measure(flow, async () => {
      await push(cdp, browser.path ?? '/');
      await waitForRouteReadiness(browser);
      await rec.quiet(quietMs, maxMs);
      await rec.start();
      await delay(idleMs);
      return { idleMs };
    });
  }
  // Hidden, as when the user switches away from the app.
  await measure('idleHidden', async () => {
    await push(cdp, '/');
    await rec.quiet(quietMs, maxMs);
    if (await setHidden(cdp, true) !== 'hidden') throw new Error('page did not hide');
    await rec.start();
    try { await delay(idleMs); } finally { await setHidden(cdp, false); }
    return { idleMs, hidden: true };
  });
  // Foreground after being away: hidden for --away-ms (not counted), then the return is counted.
  await measure('resume', async () => {
    await push(cdp, '/');
    await rec.quiet(quietMs, maxMs);
    const awayMs = Number(options['away-ms'] ?? idleMs);
    if (await setHidden(cdp, true) !== 'hidden') throw new Error('page did not hide');
    await delay(awayMs);
    await rec.start();
    await setHidden(cdp, false);
    return { awayMs, ...(await settle()) };
  });
  if (definitions.length) {
    const browser = await bindJourneyBrowser(options.cdp, cdp.pageId);
    const runSteps = async steps => {
      for (const step of steps) {
        if (!await runBrowserJourneyStep(step, {
          url: appUrl, browser, cdp: options.cdp, pageId: cdp.pageId, waitMs: maxMs,
        })) {
          throw new Error(`Unsupported census journey operation: ${step.op}`);
        }
      }
    };
    for (const flow of definitions) {
      const { browser: { fixtureOverride, measureAde }, ade } = journeys[flow];
      if (fixtureOverride && !options.journey) {
        flows[flow] = { status: 'failed', reason: 'Bind the disposable fixture with --journey' };
        continue;
      }
      const definition = await readJourneyDefinition(flow, options.journey);
      if (definition.prepare?.length) {
        await prepare(async () => { await runSteps(definition.prepare); await settle(); });
      }
      await measure(flow, async () => {
        if (flow === 'usageHowYouWork') {
          rec.setRevisedUsageSessionIds(options.fixture?.endsWith('-unconverted') ? null : definition.revisedUsageSessionIds);
        }
        // Use the browser's absolute monotonic time across document navigations.
        const start = measureAde ? await evaluate(cdp, 'performance.timeOrigin + performance.now()') : null;
        await runSteps(definition.steps);
        if (start === null) return settle();
        const painted = await waitForPaint(cdp, paintMark('true', maxMs), maxMs);
        if (painted === null) throw new Error('Journey data did not reach a paint opportunity');
        const end = await evaluate(cdp, 'performance.timeOrigin') + painted;
        const drain = flow === 'usageHowYouWork' && options.fixture === 'large-unconverted';
        return { readyMs: end - start, adeSample: { [ade.start]: start, [ade.end]: end }, ...(await settle({ drain })) };
      });
    }
  }
  for (const flow of selected) {
    if (!flows[flow] && options.flows) flows[flow] = { status: 'failed', reason: 'flow prerequisites missing' };
  }
  return { at: new Date().toISOString(), ui: new URL(options.ui).origin, flows };
}

export function formatCensusTable(run) {
  const lines = ['| flow | requests | socket events | list/snapshot reads | commits | renders | blocked ms | top routes | socket events by type | account-change kinds | top renders |', '|---|---:|---:|---:|---:|---:|---:|---|---|---|---|'];
  const top = (map, n = 6) => Object.entries(map ?? {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ×${v}`).join('; ');
  for (const [flow, row] of Object.entries(run.flows)) {
    if (row.status !== 'ok') { lines.push(`| ${flow} | ${row.status} | | | | | | ${row.reason ?? ''} | | | |`); continue; }
    lines.push(`| ${flow} | ${row.requests} | ${row.socketEvents} | ${row.snapshotReads} | ${row.commits} | ${row.renders} | ${row.blockedMs} | ${top(row.routes)} | ${top(row.socket, 5)} | ${top(row.wakeKinds, 4)} | ${top(row.topRenders, 4)} |`);
  }
  return lines.join('\n');
}

const kib = value => Number.isFinite(value) ? (value / 1024).toFixed(1) : '—';
export function formatBytesTable(run) {
  const lines = ['| flow | ready ms (frame or composer / first Session / first row / first streamed text) | requests | preflights | up KiB | HTTP down wire KiB (whole-flow body) | HTTP down decoded KiB | repeated responses (KiB) | assets (cached) | asset wire KiB | WS frames down/up (≥1 KiB, max B) | WS down KiB | WS down if deflated KiB (per msg / shared ctx) | WS up KiB | top routes by wire KiB | top socket types by KiB |',
    '|---|---:|---:|---:|---:|---:|---:|---|---|---:|---|---:|---|---:|---|---|'];
  for (const [flow, row] of Object.entries(run.flows)) {
    if (row.status !== 'ok' || !row.bytes) { lines.push(`| ${flow} | ${row.status} |`); continue; }
    const b = row.bytes;
    const wholeFlow = row.wholeFlow?.status === 'captured' || row.wholeFlow?.status === 'incomplete';
    const wire = wholeFlow ? 'bodyWire' : 'encoded';
    const topRoutes = Object.entries(row.routeBytes ?? {}).sort((x, y) => (y[1][wire] ?? -1) - (x[1][wire] ?? -1)).slice(0, 4)
      .map(([key, value]) => `${key} ×${value.count} ${kib(value[wire])}/${kib(value.decoded)}`).join('; ');
    const topSocket = Object.entries(row.socketBytes ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([key, value]) => `${key} ${kib(value)}`).join('; ');
    const ready = [row.readyMs, row.firstSessionMs && `Session ${row.firstSessionMs}`, row.firstRowMs && `row ${row.firstRowMs}`, row.firstTextMs && `text ${row.firstTextMs}`].filter(v => v != null && v !== '').join(' / ');
    lines.push(`| ${flow} | ${ready} | ${row.requests} | ${b.preflights} | ${kib(b.up)} | ${kib(wholeFlow ? b.httpBodyWire : b.httpEncoded)} | ${kib(b.httpDecoded)} | ${b.repeatedResponses} (${kib(b.repeatedEncoded)}) | ${b.assets} (${b.assetsCached}) | ${kib(b.assetEncoded)} | ${b.wsFramesDown}/${b.wsFramesUp} (${b.wsDownFramesOver1KiB}, ${b.wsDownMaxFrame}) | ${kib(b.wsDown)} | ${kib(b.wsDownDeflatedAlone)} / ${kib(b.wsDownDeflatedShared)} | ${kib(b.wsUp)} | ${topRoutes} | ${topSocket} |`);
  }
  return lines.join('\n');
}

export function formatAttributionTable(run) {
  const lines = [
    '| flow | endpoint | process | owner | purpose | call site | count | repeated | fan-out targets | reads while push open | critical reads unused before usable / observed |',
    '|---|---|---|---|---|---|---:|---:|---:|---:|---:|',
  ];
  for (const flow of Object.values(run.flows)) {
    for (const row of flow.attribution ?? []) {
      const dispositions = row.criticalReadObservations ? `${row.unusedCriticalReads} / ${row.criticalReadObservations}` : 'unobserved';
      lines.push(`| ${row.flow} | ${row.endpoint} | ${row.process} | ${row.owner} | ${row.purpose} | ${row.callSite} | ${row.count} | ${row.repeated} | ${row.fanOutTargets} | ${row.readsWhilePushOpen} | ${dispositions} |`);
    }
  }
  return lines.length > 2 ? lines.join('\n') : '';
}

export function formatRequestDetailsTable(run) {
  const lines = [
    '| flow | request | phase | trigger | initiator | endpoint | process | owner | purpose | call site | stack | request B | response wire B | decoded B | duration ms | SQL |',
    '|---|---:|---|---|---|---|---|---|---|---|---|---:|---:|---:|---:|---:|',
  ];
  for (const [flow, capture] of Object.entries(run.flows)) {
    for (const row of capture.requestDetails ?? []) {
      lines.push(`| ${flow} | ${row.order} | ${row.phase} | ${row.trigger} | ${row.initiator} | ${row.endpoint} | ${row.process} | ${row.owner} | ${row.purpose} | ${row.callSite} | ${row.initiatorStack?.join(' ← ') || '—'} | ${row.requestBytes ?? '—'} | ${row.responseBodyWireBytes ?? row.encodedBytes ?? row.responseBytes ?? '—'} | ${row.decodedBytes ?? '—'} | ${row.durationMs?.toFixed(1) ?? '—'} | ${row.sqlStatements ?? '—'} |`);
    }
  }
  return lines.length > 2 ? lines.join('\n') : '';
}

function parseArgs(argv) {
  const options = {};
  for (const arg of argv) {
    const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (match) options[match[1]] = match[2] ?? true;
  }
  return options;
}

function parseSqlHeader(name = 'x-happier-sql-stats') {
  if (typeof name !== 'string' || !/^x-happier-[a-z0-9-]+$/iu.test(name)) throw new Error('Expected the dev/QA SQL counter header name');
  return name.toLowerCase();
}

export function projectCensusObservation(flow, capture, includeRequests = true) {
  const window = Number.isFinite(capture.windowMs) && capture.windowMs >= 0 ? { windowMs: capture.windowMs } : {};
  return { status: 'ok', ...summarizeCensusFlow({ ...capture, flow, includeRequests }), ...window };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const commitRange = options['commit-range'];
  if (commitRange !== undefined && (
    typeof commitRange !== 'string' || !/^[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}$/.test(commitRange) ||
    !options.budgets || options['write-budgets']
  )) {
    throw new Error('--commit-range needs --budgets and two commit hashes in BASE..HEAD form');
  }
  if (options['write-budgets']) {
    const runs = await Promise.all(String(options.runs ?? '').split(',').filter(Boolean).map(async file => JSON.parse(await readFile(file, 'utf8'))));
    if (!runs.length) throw new Error('--write-budgets needs --runs=a.json[,b.json]');
    const byteMetrics = options['response-bytes'] === undefined ? [] : String(options['response-bytes']).split(',');
    const wasteMetrics = options['request-waste'] === undefined ? [] : String(options['request-waste']).split(',');
    await writeFile(options['write-budgets'], JSON.stringify(budgetsFromRuns(runs, options.bed ?? null, byteMetrics, wasteMetrics), null, 2) + '\n');
    return 0;
  }
  let run;
  if (options.input) run = JSON.parse(await readFile(options.input, 'utf8'));
  else if (options.observations) {
    // Fixture collectors can supply local evidence from multiple processes in a
    // common clock. Only the normal census projection is written.
    const { fixture, flows } = JSON.parse(await readFile(options.observations, 'utf8'));
    run = { fixture, flows: Object.fromEntries(Object.entries(flows).map(([flow, capture]) => [
      flow, projectCensusObservation(flow, capture, options.requests === true),
    ])) };
  } else {
    if (!options.cdp || !options.ui || !options.server) throw new Error('--cdp, --ui and --server are required (or --input=run.json or --observations=capture.json)');
    if (options.flows !== undefined && (typeof options.flows !== 'string' || options.flows.split(',').some(flow => !browserJourneyNames.includes(flow)))) {
      throw new Error(`--flows must name a subset of: ${browserJourneyNames.join(', ')}`);
    }
    run = await runLive(options);
  }
  if (options.fixture !== undefined) {
    if (typeof options.fixture !== 'string' || (run.fixture != null && run.fixture !== options.fixture)) {
      throw new Error('Capture fixture identities must match');
    }
    run.fixture = options.fixture;
  }
  const budgets = options.budgets ? JSON.parse(await readFile(options.budgets, 'utf8'))
    : registeredBudgets(run.fixture ?? null, Object.keys(run.flows), { allowUnbudgeted: true });
  if (options.out && !options.input) await writeFile(options.out, JSON.stringify(run, null, 1) + '\n', { mode: 0o600 });
  console.log(formatCensusTable(run));
  console.log(formatBytesTable(run));
  const attribution = formatAttributionTable(run);
  if (attribution) console.log(attribution);
  const details = formatRequestDetailsTable(run);
  if (details) console.log(details);
  if (!options.budgets && !Object.keys(budgets.flows).length) {
    return options.flows && Object.values(run.flows).some(flow => flow.status !== 'ok') ? 1 : 0;
  }
  const result = checkCensusBudgets(run, budgets);
  for (const row of result.failures) console.log(formatCensusBudgetBreach(row, commitRange));
  for (const flow of result.notRun) console.log(`NOT RUN ${flow}`);
  if (result.decreases.length) console.log(`${result.decreases.length} metric(s) below budget; lower the budget once the decrease is confirmed`);
  console.log(result.ok ? 'CENSUS WITHIN BUDGET' : 'CENSUS FAILED');
  return result.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => process.exit(code), error => { console.error(`request-census: ${error.message}`); process.exit(1); });
}
