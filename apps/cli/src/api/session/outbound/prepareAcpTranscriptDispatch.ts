import { randomUUID } from 'node:crypto';
import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol';
import { buildAcpAgentMessageEnvelope } from '../acpMessageEnvelope';
import type { ACPMessageData, ACPProvider } from '../sessionMessageTypes';
import { normalizeAcpSessionMessageBody } from '../sessionOutboundMessageNormalization';
import { readSidechainId } from './shared';

export type TranscriptDispatchToolMaps = Readonly<{
  toolCallCanonicalNameByProviderAndId: Map<string, { rawToolName: string; canonicalToolName: string }>;
  permissionToolCallRawInputByProviderAndId: Map<string, unknown>;
  toolCallInputByProviderAndId: Map<string, unknown>;
  maxToolCallCacheEntries?: number | undefined;
}>;

export function prepareAcpTranscriptDispatch(params: Readonly<{
  provider: ACPProvider;
  source?: ToolNormalizationSourceV3;
  body: ACPMessageData;
  meta?: Record<string, unknown>;
  localId?: string;
}> & TranscriptDispatchToolMaps): Readonly<{
  normalizedBody: ACPMessageData;
  source?: ToolNormalizationSourceV3;
  content: ReturnType<typeof buildAcpAgentMessageEnvelope>;
  localId: string;
  sidechainId: string | null;
}> {
  // The envelope codec is ACP even when a selected native runtime publishes through it.
  // Current producers carry their admitted source; historical replay retains its decoded provenance.
  const source = params.source;
  const normalizedBody = source ? normalizeAcpSessionMessageBody({
    source,
    provider: params.provider,
    body: params.body,
    toolCallCanonicalNameByProviderAndId: params.toolCallCanonicalNameByProviderAndId,
    permissionToolCallRawInputByProviderAndId: params.permissionToolCallRawInputByProviderAndId,
    toolCallInputByProviderAndId: params.toolCallInputByProviderAndId,
    maxToolCallCacheEntries: params.maxToolCallCacheEntries,
  }) : params.body;
  const localId = typeof params.localId === 'string' && params.localId.length > 0 ? params.localId : randomUUID();
  const sidechainId = readSidechainId(normalizedBody.sidechainId);
  const content = buildAcpAgentMessageEnvelope({
    provider: params.provider,
    body: normalizedBody,
    meta: params.meta,
  });

  return {
    normalizedBody,
    ...(source ? { source } : {}),
    content,
    localId,
    sidechainId,
  };
}
