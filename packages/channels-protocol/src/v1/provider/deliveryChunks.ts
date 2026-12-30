import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { countConversationTextUnits } from '../text.js';
import type { ConversationDeliveryInputV1, ConversationDeliveryResultV1 } from './delivery.js';
import type { ConversationResolvedEndpointV1 } from './resolution.js';
import type { ConversationOutboundTextLimitV1 } from './setup.js';

/**
 * Split using the units preserved by the provider formatter.
 * The native-limit formatting contract preserves unit counts, so this measure
 * includes the eventual provider rendering and mention suppression as well.
 */
function splitConversationOutboundText(text: string, limit: ConversationOutboundTextLimitV1): readonly string[] | null {
  type Fence = { start: number; bodyStart: number; closeStart: number; end: number; opener: string; marker: string; fits: boolean; closed: boolean };
  const fences: Fence[] = [];
  let open: Omit<Fence, 'closeStart' | 'end' | 'fits' | 'closed'> | undefined;
  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm)) {
    const marker = line[1]!;
    const info = line[2]!;
    if (open) {
      if (marker[0] !== open.marker[0] || marker.length < open.marker.length || info.trim()) continue;
      // The newline following a closing fence is prose separation, not part
      // of the block. A block exactly at the native ceiling still fits whole.
      const end = line.index + line[0].replace(/\r?\n$/, '').length;
      fences.push({ ...open, closeStart: line.index, end, closed: true,
        fits: countConversationTextUnits(text.slice(open.start, end), limit.unit) <= limit.maximum });
      open = undefined;
    } else if (marker[0] !== '`' || !info.includes('`')) {
      open = { start: line.index, bodyStart: line.index + line[0].length,
        opener: line[0].replace(/\r?\n$/, '') + '\n', marker };
    }
  }
  if (open) fences.push({ ...open, closeStart: text.length, end: text.length, fits: false, closed: false });

  // Keep original whitespace. These ranks are preferences, never truncation.
  const ranks = new Map<number, number>();
  for (const boundary of text.matchAll(/((?:\r?\n[\t ]*){2,})|(\r?\n)|([^\S\r\n]+)/g)) {
    ranks.set(boundary.index + boundary[0].length, boundary[1] ? 3 : boundary[2] ? 2 : 1);
  }
  let fenceIndex = 0;
  const points = Array.from(new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text), ({ segment, index }) => {
    const end = index + segment.length;
    while (fences[fenceIndex] && (fences[fenceIndex]!.end < end
      || (fences[fenceIndex]!.end === end && fences[fenceIndex]!.closed))) fenceIndex++;
    const fence = fences[fenceIndex];
    return { end, segment, units: countConversationTextUnits(segment, limit.unit),
      fence: fence && fence.start < end ? fence : undefined };
  });
  const chunks: string[] = [];
  let start = 0;
  let first = 0;
  let prefix = '';
  while (first < points.length) {
    let units = countConversationTextUnits(prefix, limit.unit);
    let selected: { index: number; suffix: string; fence: Fence | undefined; rank: number } | undefined;
    for (let index = first; index < points.length; index++) {
      const point = points[index]!;
      units += point.units;
      if (units > limit.maximum) break;
      const fence = point.fence;
      // A fitting block is atomic. Even a long block's opening/closing lines
      // remain atomic; only its body may be continued in another message.
      if (fence && (fence.fits || point.end <= fence.bodyStart
        || (fence.closed && point.end >= fence.closeStart))) continue;
      const suffix = fence ? `${point.segment.endsWith('\n') ? '' : '\n'}${fence.marker}` : '';
      if (units + countConversationTextUnits(suffix, limit.unit) > limit.maximum) continue;
      const rank = point.end === text.length ? 4 : ranks.get(point.end) ?? 0;
      if (selected === undefined || rank >= selected.rank) selected = { index, suffix, fence, rank };
    }
    if (selected === undefined) return null;
    const end = points[selected.index]!.end;
    chunks.push(prefix + text.slice(start, end) + selected.suffix);
    prefix = selected.fence?.opener ?? '';
    start = end;
    first = selected.index + 1;
  }
  return chunks;
}

/** External-effect evidence cannot bind a returned thread to a different mailbox. */
export function normalizeConversationStartedThreadResultV1(
  delivery: Pick<ConversationDeliveryInputV1, 'newThread' | 'endpoint'>,
  result: ConversationDeliveryResultV1,
): ConversationDeliveryResultV1 {
  if (delivery.newThread === undefined || (result.kind !== 'delivered' && result.kind !== 'outcomeUnknown')
    || result.endpoint === undefined
    || (result.endpoint.kind === 'thread' && result.endpoint.parentId === delivery.endpoint.id)) return result;
  return { kind: 'outcomeUnknown', ...(result.providerMessageIds === undefined ? {} : { providerMessageIds: result.providerMessageIds }) };
}

type ChunkDeliveryResult = ConversationDeliveryResultV1
  | Readonly<{ kind: 'suppressedBeforeProviderEffect'; reason: 'cancelled' }>;

/** Send a complete text through the admitted transport, following the first chunk into any newly created thread. */
export async function deliverConversationTextChunksV1(options: Readonly<{
  delivery: ConversationDeliveryInputV1;
  limit?: ConversationOutboundTextLimitV1;
  signal: AbortSignal;
  deliver(input: ConversationDeliveryInputV1): Promise<ConversationDeliveryResultV1>;
}>): Promise<ChunkDeliveryResult> {
  const { delivery, limit, signal, deliver } = options;
  const { content, newThread, ...continuation } = delivery;
  if (limit === undefined || countConversationTextUnits(content.text, limit.unit) <= limit.maximum) {
    return await deliver(delivery);
  }
  const chunks = splitConversationOutboundText(content.text, limit);
  if (chunks === null) return { kind: 'notDelivered', retry: 'never' };

  const providerMessageIds: string[] = [];
  let createdEndpoint: ConversationResolvedEndpointV1 | undefined;
  const incomplete = (failedChunk: number): ConversationDeliveryResultV1 => newThread === undefined
    ? { kind: 'partial', providerMessageIds, failedChunk }
    : { kind: 'outcomeUnknown', providerMessageIds, ...(createdEndpoint === undefined ? {} : { endpoint: createdEndpoint }) };
  for (const [index, text] of chunks.entries()) {
    // Preserve the bounded idempotency key used by Session delivery and redrive.
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([delivery.deliveryKey, index])));
    if (signal.aborted) return index === 0
      ? { kind: 'suppressedBeforeProviderEffect', reason: 'cancelled' }
      : incomplete(index);
    const deliveryKey = `channels:chunk:v1:${encodeBase64(new Uint8Array(digest), 'base64url')}`;
    const result = normalizeConversationStartedThreadResultV1(delivery, await deliver({
      ...continuation,
      ...(index === 0 && newThread !== undefined ? { newThread } : {}),
      ...(createdEndpoint === undefined ? {} : { endpoint: createdEndpoint }),
      content: { ...content, text }, deliveryKey, chunkIndex: index,
    }));
    if (result.kind === 'delivered') {
      providerMessageIds.push(...result.providerMessageIds);
      if (newThread !== undefined && index === 0) {
        createdEndpoint = result.endpoint;
        // A missing child leaves no safe address for the rest of the text.
        if (createdEndpoint === undefined) return incomplete(index);
      }
      continue;
    }
    if (result.kind === 'outcomeUnknown') return { ...result,
      providerMessageIds: [...providerMessageIds, ...(result.providerMessageIds ?? [])],
      ...(createdEndpoint === undefined ? {} : { endpoint: createdEndpoint }),
    };
    if (result.kind === 'partial') {
      providerMessageIds.push(...result.providerMessageIds);
      return incomplete(index);
    }
    return index === 0 ? result : incomplete(index);
  }
  return { kind: 'delivered', providerMessageIds,
    ...(createdEndpoint === undefined ? {} : { endpoint: createdEndpoint }) };
}
