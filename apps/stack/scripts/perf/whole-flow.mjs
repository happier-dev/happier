import { JOURNEY_GAP_LIMIT_MS, readCaptureRequestId, readJourneyInterval, shouldIncludeLogRecord } from './analysis.mjs';

export function isWholeFlowRecord(record, startMs, endMs) {
  if (record.module === 'home-http' || record.module === 'home-http-unmeasured' || record.module === 'home-rpc') {
    const startedAt = record.atMs - record.durationMs;
    return startedAt >= startMs && startedAt < endMs;
  }
  if (record.phase) {
    const interval = readJourneyInterval({ ...record, durationMs: record.durationMs ?? record.elapsedMs });
    return interval.endMs >= startMs && interval.startMs < endMs;
  }
  return shouldIncludeLogRecord(record, startMs, endMs);
}

export function assertSameWholeFlowRuntime(initial, snapshot, roles) {
  for (const role of roles) {
    const identity = snapshot.identity.roles[role];
    const before = initial.identity.roles[role];
    if (!identity?.loaded || identity.selected !== identity.loaded || identity.loaded !== before?.loaded
      || !snapshot[role] || snapshot[role].pid !== initial[role]?.pid) {
      throw new Error(`${role} loaded runtime identity or PID changed during the capture`);
    }
  }
}

export function joinWholeFlow(records, { startMs, endMs }, { browser = false, browserEvidence } = {}) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw new Error('Whole-flow capture requires startMs and endMs on the Home wall clock');
  }
  const requests = [], rpcCalls = [], spans = [], cliSpans = [], freezes = [];
  const http = [], rpc = [], unjoinedHomeRequests = [];
  let unmeasuredHomeRequests = 0;
  for (const record of records) {
    if (!isWholeFlowRecord(record, startMs, endMs)) continue;
    const { role, module, atMs, file, ...fields } = record;
    if (role === 'server' && module === 'home-http-unmeasured') {
      if (!browser || fields.origin?.process !== 'ui') unmeasuredHomeRequests++;
    } else if (role === 'server' && (module === 'home-http' || module === 'home-rpc')) {
      const timestamp = atMs - fields.durationMs;
      const row = { ...fields, timestamp, fingerprint: null };
      if (module === 'home-http') {
        http.push(row);
        if (browser && (fields.origin?.process === 'ui' || browserEvidence?.requestIds.has(fields.requestId))) continue;
        // Without a browser-side request ID, an untagged Home completion can
        // describe the same request or independently observed background work.
        if (browserEvidence?.hasUncorrelatedRequests && !fields.origin) unjoinedHomeRequests.push(row);
        else requests.push(row);
      } else {
        rpc.push(row);
        if (fields.origin && fields.origin.process !== 'ui') rpcCalls.push(row);
      }
    } else if (module === 'event-loop-freeze' && fields.processRole === 'daemon') {
      freezes.push({ atMs, operation: fields.operation, maxDelayMs: fields.maxDelayMs, sampleStartedAtMs: fields.sampleStartedAtMs });
    } else if (fields.phase && (role === 'daemon' || role === 'cli') && (module !== 'web-latency' || fields.status !== 'started')) {
      const interval = readJourneyInterval({ ...record, durationMs: fields.durationMs ?? fields.elapsedMs });
      const requestId = readCaptureRequestId(fields.requestId)?.replace(/^rpc_/u, '');
      (role === 'daemon' ? spans : cliSpans).push({ ...interval, durationMs: interval.endMs - interval.startMs,
        ...(requestId ? { requestId } : {}) });
    }
  }
  spans.sort((a, b) => a.startMs - b.startMs);
  cliSpans.sort((a, b) => a.startMs - b.startMs);
  http.sort((a, b) => a.timestamp - b.timestamp);
  rpc.sort((a, b) => a.timestamp - b.timestamp);
  return { requests, rpcCalls, unmeasuredHomeRequests, unjoinedHomeRequests, serverTimeline: { http, rpc }, daemonTimeline: { spans, cliSpans, freezes,
    longSpans: spans.filter(span => span.durationMs > JOURNEY_GAP_LIMIT_MS) } };
}
