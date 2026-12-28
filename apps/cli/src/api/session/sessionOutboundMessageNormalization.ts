import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol';
import { parseMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { normalizeToolCallV2, normalizeToolResultV2 } from '@/agent/tools/normalization';
import { setBoundedMap } from '@/utils/collections/lru';
import { resolveHappierToolResultObservationProjector } from '@/agent/tools/happierTools/resultObservation';

import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import {
  backfillPermissionRequestOptionsInput,
  extractPermissionToolCallRawInput,
  getToolCallNameKey,
} from './toolCallInputHints';

type ToolCallNormalization = {
  rawToolName: string;
  canonicalToolName: string;
  projectObservationOutput?: (output: unknown) => unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function ensureOpaqueAcpToolCallInputEnvelope(input: unknown, toolName: string): unknown {
  const record = asRecord(input);
  if (!record) return input;

  const hasAcp = Object.prototype.hasOwnProperty.call(record, '_acp');
  // MCP inputs are the tool's arguments. ACP's location default is a transport detail.
  const needsLocations = !Object.hasOwn(record, 'locations') && !parseMcpToolWireNameV1(toolName);
  if (hasAcp && !needsLocations) return input;

  const next: Record<string, unknown> = { ...record };
  if (!hasAcp) next._acp = {};
  if (needsLocations) next.locations = [];
  return next;
}

function ensureOpaqueAcpToolResultOutputEnvelope(output: unknown): unknown {
  const record = asRecord(output);
  if (record) {
    if (Object.prototype.hasOwnProperty.call(record, '_acp')) return output;
    return { ...record, _acp: {} };
  }

  return { output, _acp: {} };
}

function setToolCallCacheEntry<K, V>(params: Readonly<{
  map: Map<K, V>;
  key: K;
  value: V;
  maxEntries?: number;
}>): void {
  if (typeof params.maxEntries === 'number' && Number.isFinite(params.maxEntries)) {
    setBoundedMap(params.map, params.key, params.value, params.maxEntries);
    return;
  }
  params.map.set(params.key, params.value);
}

export function normalizeCodexSessionMessageBody(params: {
  source: ToolNormalizationSourceV3;
  body: any;
  toolCallCanonicalNameByProviderAndId: Map<string, ToolCallNormalization>;
  maxToolCallCacheEntries?: number | undefined;
  debug: (message: string, data?: Record<string, unknown>) => void;
}): any {
  const body = params.body;

  if (body?.type === 'tool-call') {
    const callId = typeof body.callId === 'string' ? body.callId : undefined;
    const rawToolName = String(body?.name ?? '');
    const { canonicalToolName, input } = normalizeToolCallV2({
      source: params.source,
      toolName: rawToolName,
      rawInput: body?.input,
      callId,
    });
    if (callId) {
      setToolCallCacheEntry({
        map: params.toolCallCanonicalNameByProviderAndId,
        key: getToolCallNameKey('codex', callId),
        value: {
          rawToolName,
          canonicalToolName,
          projectObservationOutput: resolveHappierToolResultObservationProjector(canonicalToolName, input),
        },
        maxEntries: params.maxToolCallCacheEntries,
      });
    }
    return { ...body, name: canonicalToolName, input };
  }

  if (body?.type === 'tool-call-result') {
    const callId = typeof body.callId === 'string' ? body.callId : undefined;
    const mapping = callId
      ? params.toolCallCanonicalNameByProviderAndId.get(getToolCallNameKey('codex', callId))
      : undefined;
    if (callId && !mapping) {
      params.debug('[Codex] Received tool-call-result without prior tool-call mapping (callId mismatch?)', {
        callId,
        type: body?.type,
      });
    }
    const canonicalToolName = mapping?.canonicalToolName ?? 'Unknown';
    const rawToolName = mapping?.rawToolName ?? 'unknown';
    const output = normalizeToolResultV2({
      source: params.source,
      rawToolName,
      canonicalToolName,
      rawOutput: mapping?.projectObservationOutput ? mapping.projectObservationOutput(body?.output) : body?.output,
    });
    return { ...body, output };
  }

  return body;
}

export function normalizeAcpSessionMessageBody(params: {
  source: ToolNormalizationSourceV3;
  provider: ACPProvider;
  body: ACPMessageData;
  toolCallCanonicalNameByProviderAndId: Map<string, ToolCallNormalization>;
  permissionToolCallRawInputByProviderAndId: Map<string, unknown>;
  toolCallInputByProviderAndId: Map<string, unknown>;
  maxToolCallCacheEntries?: number | undefined;
}): ACPMessageData {
  const { provider, body } = params;

  // V2 tool-call normalization (canonical tool names + canonical input aliases + _happier/_raw).
  if (body.type === 'tool-call') {
    const callId = body.callId;
    const rawToolName = body.name;
    const rawInputHint = params.permissionToolCallRawInputByProviderAndId.get(
      getToolCallNameKey(provider, callId),
    );
    const hintedRawInput = (() => {
      if (!rawInputHint) return body.input;
      if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) return rawInputHint;
      if (typeof rawInputHint !== 'object' || Array.isArray(rawInputHint)) return body.input;
      return { ...(rawInputHint as Record<string, unknown>), ...(body.input as Record<string, unknown>) };
    })();
    const { canonicalToolName, input } = normalizeToolCallV2({
      source: params.source,
      toolName: rawToolName,
      rawInput: hintedRawInput,
      callId,
    });
    const inputWithOpaque = ensureOpaqueAcpToolCallInputEnvelope(input, canonicalToolName);
    const key = getToolCallNameKey(provider, callId);
    setToolCallCacheEntry({
      map: params.toolCallCanonicalNameByProviderAndId,
      key,
      value: {
        rawToolName,
        canonicalToolName,
        projectObservationOutput: resolveHappierToolResultObservationProjector(canonicalToolName, input),
      },
      maxEntries: params.maxToolCallCacheEntries,
    });
    setToolCallCacheEntry({
      map: params.toolCallInputByProviderAndId,
      key,
      value: inputWithOpaque,
      maxEntries: params.maxToolCallCacheEntries,
    });
    params.permissionToolCallRawInputByProviderAndId.delete(key);
    return { ...body, name: canonicalToolName, input: inputWithOpaque };
  }

  if (body.type === 'permission-request') {
    const rawInputHint = extractPermissionToolCallRawInput(body.options);
    const nextOptions =
      rawInputHint != null ? backfillPermissionRequestOptionsInput(body.options, rawInputHint) : body.options;
    if (rawInputHint != null) {
      setToolCallCacheEntry({
        map: params.permissionToolCallRawInputByProviderAndId,
        key: getToolCallNameKey(provider, body.permissionId),
        value: rawInputHint,
        maxEntries: params.maxToolCallCacheEntries,
      });
    }
    let { canonicalToolName } = normalizeToolCallV2({
      source: params.source,
      toolName: body.toolName,
      rawInput: rawInputHint ?? nextOptions ?? {},
      callId: body.permissionId,
    });
    if (
      canonicalToolName === 'Write' &&
      typeof body.permissionId === 'string' &&
      body.permissionId.startsWith('write_todos')
    ) {
      canonicalToolName = 'TodoWrite';
    }
    return { ...body, toolName: canonicalToolName, options: nextOptions };
  }

  // Infer isError on tool results (preserve existing behavior).
  if (body.type === 'tool-result') {
    const callId = body.callId;
    const key = getToolCallNameKey(provider, callId);
    const mapping = params.toolCallCanonicalNameByProviderAndId.get(key);
    const canonicalToolName = mapping?.canonicalToolName ?? 'Unknown';
    const rawToolName = mapping?.rawToolName ?? 'unknown';

    const output = normalizeToolResultV2({
      source: params.source,
      rawToolName,
      canonicalToolName,
      rawOutput: mapping?.projectObservationOutput ? mapping.projectObservationOutput(body.output) : body.output,
    });
    const outputWithOpaque = ensureOpaqueAcpToolResultOutputEnvelope(output);

    const maybePatchedOutput = (() => {
      if (canonicalToolName !== 'TodoWrite' && canonicalToolName !== 'TodoRead') return outputWithOpaque;
      const outputRecord =
        outputWithOpaque && typeof outputWithOpaque === 'object' && !Array.isArray(outputWithOpaque)
          ? (outputWithOpaque as Record<string, unknown>)
          : null;
      if (!outputRecord) return outputWithOpaque;
      const existingTodos = Array.isArray((outputRecord as any).todos)
        ? ((outputRecord as any).todos as unknown[])
        : null;
      if (existingTodos && existingTodos.length > 0) return outputWithOpaque;

      const input = params.toolCallInputByProviderAndId.get(key);
      const inputRecord =
        input && typeof input === 'object' && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : null;
      const todos =
        inputRecord && Array.isArray((inputRecord as any).todos)
          ? ((inputRecord as any).todos as unknown[])
          : null;
      if (!todos || todos.length === 0) return outputWithOpaque;
      return { ...outputRecord, todos };
    })();

    // Avoid unbounded growth for tool calls that don't need later reconciliation.
    params.toolCallInputByProviderAndId.delete(key);

    if (typeof (body as any).isError === 'boolean') {
      return { ...(body as any), output: maybePatchedOutput } as ACPMessageData;
    }
    if (!maybePatchedOutput || typeof maybePatchedOutput !== 'object' || Array.isArray(maybePatchedOutput)) {
      return { ...(body as any), output: maybePatchedOutput } as ACPMessageData;
    }

    const record = maybePatchedOutput as Record<string, unknown>;
    const status = typeof record.status === 'string' ? record.status : null;
    const error = typeof record.error === 'string' ? record.error : null;
    const exitCode =
      typeof record.exit_code === 'number'
        ? record.exit_code
        : typeof record.exitCode === 'number'
          ? record.exitCode
          : null;
    const isError =
      Boolean(error && error.length > 0) || status === 'failed' || status === 'cancelled' || status === 'error';
    const inferredIsError =
      isError ||
      (typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0) ||
      record.ok === false ||
      record.success === false ||
      record.applied === false;
    return inferredIsError
      ? ({ ...(body as any), output: record, isError: true } as ACPMessageData)
      : ({ ...(body as any), output: record } as ACPMessageData);
  }

  return body;
}
