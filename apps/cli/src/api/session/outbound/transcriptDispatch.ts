import { recordToolTraceEvent } from '@/agent/tools/trace/toolTrace';
import { writeSessionStateFieldWithMetadataPortBestEffort } from '@/agent/runtime/state/writeSessionStateFieldWithMetadataPort';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import type {
  SessionStateApplyReason,
  SessionStateFieldWriteValue,
  RuntimeOutboundTranscriptDispatchPlanV1,
  RuntimeOutboundTranscriptPostSendEffectV1,
  RuntimeOutboundTranscriptToolTraceEventV1,
} from '@happier-dev/agents';
import { SessionStateFieldIdSchema } from '@happier-dev/protocol/sessions/state/fieldRegistrySchema';
import type { SessionStateFieldId, ToolNormalizationSourceV3 } from '@happier-dev/protocol';

import { normalizeUsageObservation } from '../../../usage/usageObservation';
import { buildLegacyUsageReportFromUsageObservation } from '../../../usage/legacy/legacyUsageTransport';
import type {
  ACPMessageData,
  ACPProvider,
} from '../sessionMessageTypes';
import { resolveAcpSessionMessageRole } from '../messageRole';
import type { PostSendReactionPort } from '../client/reactions/providers/postSendReactionPort';
import { publishTokenCountUsageObservation } from '../client/reactions/usagePublishing';
import { prepareAcpTranscriptDispatch, type TranscriptDispatchToolMaps } from './prepareAcpTranscriptDispatch';

export { prepareAcpTranscriptDispatch, type TranscriptDispatchToolMaps } from './prepareAcpTranscriptDispatch';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isDisplayTitleValue(value: unknown): value is Readonly<{ title: string; updatedAt: number }> {
  const record = asRecord(value);
  return typeof record?.title === 'string'
    && typeof record.updatedAt === 'number'
    && Number.isFinite(record.updatedAt);
}

function readSessionStateApplyReason(value: unknown): SessionStateApplyReason {
  return value === 'user-mutation' || value === 'spawn' || value === 'reconciliation'
    ? value
    : 'reconciliation';
}

function applyMetadataFieldEffect(
  port: PostSendReactionPort,
  effect: Extract<RuntimeOutboundTranscriptPostSendEffectV1, { type: 'metadataField' }>,
): void {
  const parsedFieldId = SessionStateFieldIdSchema.safeParse(effect.fieldId);
  if (!parsedFieldId.success) {
    return;
  }
  const fieldId = parsedFieldId.data;

  if (fieldId === 'display.title' && !isDisplayTitleValue(effect.value)) {
    return;
  }

  writeSessionStateFieldWithMetadataPortBestEffort({
    sessionId: port.sessionId,
    fieldId,
    value: effect.value as SessionStateFieldWriteValue<SessionStateFieldId>,
    updateMetadata: port.updateMetadata,
    reason: readSessionStateApplyReason(effect.reason),
    metadataReason: effect.metadataReason ?? 'runtime_outbound_transcript_dispatch',
  });
}

function applyUsageObservationEffect(
  port: PostSendReactionPort,
  effect: Extract<RuntimeOutboundTranscriptPostSendEffectV1, { type: 'usageObservation' }>,
): void {
  try {
    const observation = normalizeUsageObservation(effect.observation);
    if (!observation) return;
    logger.debugLargeJson('[SOCKET] Sending usage data:', buildLegacyUsageReportFromUsageObservation({
      sessionId: port.sessionId,
      observation,
    }));
    void port.usageObservationPublisher.publish({
      sessionId: port.sessionId,
      observation,
      backendMode: effect.backendMode ?? null,
      externalKey: effect.externalKey ?? null,
    }).catch((error) => {
      logger.debug('[SOCKET] Failed to send usage data:', serializeAxiosErrorForLog(error));
    });
  } catch (error) {
    logger.debug('[SOCKET] Failed to send usage data:', serializeAxiosErrorForLog(error));
  }
}

export function applyRuntimeOutboundTranscriptPostSendEffects(
  port: PostSendReactionPort,
  effects: readonly RuntimeOutboundTranscriptPostSendEffectV1[] | undefined,
): void {
  for (const effect of effects ?? []) {
    switch (effect.type) {
      case 'usageObservation':
        applyUsageObservationEffect(port, effect);
        break;
      case 'tokenCountUsageObservation':
        void publishTokenCountUsageObservation({
          sessionId: port.sessionId,
          publisher: port.usageObservationPublisher,
          provider: effect.provider,
          body: effect.body,
          backendMode: effect.backendMode ?? null,
          externalKey: effect.externalKey ?? null,
        });
        break;
      case 'metadataField':
        applyMetadataFieldEffect(port, effect);
        break;
    }
  }
}

export function recordRuntimeOutboundTranscriptToolTraceEvents(
  sessionId: string,
  events: readonly RuntimeOutboundTranscriptToolTraceEventV1[] | undefined,
): void {
  for (const event of events ?? []) {
    recordToolTraceEvent({
      direction: 'outbound',
      sessionId,
      source: event.source,
      kind: event.kind,
      payload: event.payload,
      localId: event.localId,
    });
  }
}

export function buildAcpRuntimeOutboundTranscriptDispatchPlan(params: Readonly<{
  provider: ACPProvider;
  source?: ToolNormalizationSourceV3;
  body: ACPMessageData;
  meta?: Record<string, unknown>;
  localId?: string;
}> & TranscriptDispatchToolMaps): RuntimeOutboundTranscriptDispatchPlanV1 & Readonly<{
  normalizedBody: ACPMessageData;
}> {
  const prepared = prepareAcpTranscriptDispatch(params);
  return {
    normalizedBody: prepared.normalizedBody,
    content: prepared.content,
    localId: prepared.localId,
    sidechainId: prepared.sidechainId,
    messageRole: resolveAcpSessionMessageRole(prepared.normalizedBody),
    logErrorMessage: '[SOCKET] Failed to commit agent message (non-fatal)',
    outboundShapeLogs: [{
      label: `acp:${params.provider}:${prepared.normalizedBody.type}`,
      payload: prepared.normalizedBody,
    }],
    disconnectedLog: {
      context: `${params.provider} ACP message`,
      details: { type: prepared.normalizedBody.type },
    },
  };
}
