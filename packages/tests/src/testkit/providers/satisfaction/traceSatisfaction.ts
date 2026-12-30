import { getCallIdForIndex, getToolNameForKey } from '../../../../../../apps/cli/src/agent/tools/trace/extractToolTraceFixtures';
import { getToolTraceFixtureBaseKeys, readToolTraceFixtureKeySuffix } from '../../../../../../apps/cli/src/agent/tools/trace/toolTraceFixtureKeys';
import { getToolTraceSourceKey } from '../../../../../../apps/cli/src/agent/tools/trace/toolTraceEvent';

import type { ProviderTraceEvent } from '../types';
import { shouldEnqueueNextStepAfterSatisfaction } from '../harness/harnessSignals';

import { payloadContainsSubstring } from './payloadContainsSubstring';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

function readStringField(record: UnknownRecord | null, keys: string[]): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function normalizeToolName(toolName: unknown): string | null {
  if (typeof toolName !== 'string') return null;
  const trimmed = toolName.trim();
  if (!trimmed) return null;
  return trimmed.toLowerCase();
}

function callIndexKey(event: ProviderTraceEvent, callId: string): string {
  return `${getToolTraceSourceKey(event)}/${event.sessionId}/${callId}`;
}

function buildCallIdToToolNameIndex(events: ProviderTraceEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events) {
    if (e.kind !== 'tool-call' && e.kind !== 'permission-request') continue;
    const callId = getCallIdForIndex(e);
    const toolName = normalizeToolName(getToolNameForKey(e));
    if (!callId || !toolName) continue;
    out.set(callIndexKey(e, callId), toolName);
  }
  return out;
}

function resolveToolNameForResultEvent(event: ProviderTraceEvent, index: Map<string, string>): string | null {
  const callId = getCallIdForIndex(event);
  if (!callId) return null;
  return index.get(callIndexKey(event, callId)) ?? null;
}

export function isImportedTraceEvent(event: ProviderTraceEvent): boolean {
  if (typeof event.localId === 'string' && event.localId.startsWith('acp-import:')) return true;
  const payload = asRecord(event.payload);
  const payloadId = readStringField(payload, ['id', 'eventId']);
  if (payloadId && payloadId.startsWith('import-')) return true;
  return false;
}

export function filterImportedTraceEvents(events: ProviderTraceEvent[]): ProviderTraceEvent[] {
  return events.filter((event) => !isImportedTraceEvent(event));
}

export function hasTraceForKey(events: ProviderTraceEvent[], key: string): boolean {
  const callIdIndex = buildCallIdToToolNameIndex(events);

  return events.some(event => {
    const isResult = event.kind === 'tool-result' || event.kind === 'tool-call-result';
    if (!isResult && event.kind !== 'tool-call' && event.kind !== 'permission-request') return false;

    const kinds = event.kind === 'tool-call-result' ? [event.kind, 'tool-result'] : [event.kind];
    const observedName = normalizeToolName(getToolNameForKey(event))
      ?? (isResult ? resolveToolNameForResultEvent(event, callIdIndex) : null);
    return kinds.some(kind => getToolTraceFixtureBaseKeys(event, kind).some(base => {
      if (!base) return false;
      const suffix = readToolTraceFixtureKeySuffix(key, base);
      return suffix === '' || (observedName !== null && normalizeToolName(suffix) === observedName);
    }));
  });
}

export function scenarioSatisfiedByTrace(events: ProviderTraceEvent[], scenario: {
  requiredFixtureKeys?: string[];
  requiredAnyFixtureKeys?: string[][];
  requiredTraceSubstrings?: string[];
}, turnCompletion?: Omit<Parameters<typeof shouldEnqueueNextStepAfterSatisfaction>[0], 'traceEvents'>): boolean {
  for (const key of scenario.requiredFixtureKeys ?? []) {
    if (!hasTraceForKey(events, key)) return false;
  }
  for (const bucket of scenario.requiredAnyFixtureKeys ?? []) {
    if (!bucket.some((k) => hasTraceForKey(events, k))) return false;
  }
  for (const needle of scenario.requiredTraceSubstrings ?? []) {
    const ok = events.some((e) => payloadContainsSubstring(e.payload, needle));
    if (!ok) return false;
  }
  return !turnCompletion || shouldEnqueueNextStepAfterSatisfaction({ ...turnCompletion, traceEvents: events });
}

export function checkMaxTraceEvents(
  events: ProviderTraceEvent[],
  limits: { toolCalls?: number; toolResults?: number; permissionRequests?: number },
): { ok: true } | { ok: false; reason: string } {
  // These traces are based on "UI tool events" (tool-call/tool-result) and may include streaming updates
  // for the same callId. For deterministic e2e assertions we cap the number of *distinct* calls/results,
  // not raw event rows.
  const toolCallIds = new Set<string>();
  let toolCallsWithoutId = 0;
  for (const e of events) {
    if (e.kind !== 'tool-call') continue;
    const callId = getCallIdForIndex(e);
    if (!callId) {
      toolCallsWithoutId++;
      continue;
    }
    toolCallIds.add(callIndexKey(e, callId));
  }

  const toolResultIds = new Set<string>();
  let toolResultsWithoutId = 0;
  for (const e of events) {
    if (e.kind !== 'tool-result' && e.kind !== 'tool-call-result') continue;
    const callId = getCallIdForIndex(e);
    if (!callId) {
      toolResultsWithoutId++;
      continue;
    }
    toolResultIds.add(callIndexKey(e, callId));
  }

  const permissionRequestIds = new Set<string>();
  let permissionRequestsWithoutId = 0;
  for (const e of events) {
    if (e.kind !== 'permission-request') continue;
    const callId = getCallIdForIndex(e);
    if (!callId) {
      permissionRequestsWithoutId++;
      continue;
    }
    permissionRequestIds.add(callIndexKey(e, callId));
  }

  const toolCalls = toolCallIds.size + toolCallsWithoutId;
  const toolResults = toolResultIds.size + toolResultsWithoutId;
  const permissionRequests = permissionRequestIds.size + permissionRequestsWithoutId;

  if (typeof limits.toolCalls === 'number' && toolCalls > limits.toolCalls) {
    return { ok: false, reason: `Exceeded max toolCalls (${toolCalls} > ${limits.toolCalls})` };
  }
  if (typeof limits.toolResults === 'number' && toolResults > limits.toolResults) {
    return { ok: false, reason: `Exceeded max toolResults (${toolResults} > ${limits.toolResults})` };
  }
  if (typeof limits.permissionRequests === 'number' && permissionRequests > limits.permissionRequests) {
    return { ok: false, reason: `Exceeded max permissionRequests (${permissionRequests} > ${limits.permissionRequests})` };
  }

  return { ok: true };
}
