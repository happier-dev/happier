import type { SessionMessagePageRowV1, SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { throwIfAborted } from '../abortSignal.js';

export type SessionMessageRepairTarget = Readonly<{ messageId: string; seq: number }>;

/** Refetch target ranges without owning the transcript window or its tail cursor. */
export async function repairSessionMessagesTargets(params: Readonly<{
  targets: readonly SessionMessageRepairTarget[];
  pageSize?: number;
  fetchPage: (afterSeq: number, signal: AbortSignal, targetIds: ReadonlySet<string>) => Promise<SessionMessagesPageV1>;
  signal: AbortSignal;
  onPage?: (messages: readonly SessionMessagePageRowV1[], targetIds: ReadonlySet<string>) => Promise<void | ReadonlySet<string>> | void | ReadonlySet<string>;
  onResolvedMessageIds?: (messageIds: ReadonlySet<string>) => void;
}>): Promise<ReadonlySet<string>> {
  let isTargetsSorted = true;
  for (let i = 1; i < params.targets.length; i += 1) {
    if (params.targets[i]!.seq < params.targets[i - 1]!.seq) {
      isTargetsSorted = false;
      break;
    }
  }
  const targets = isTargetsSorted
    ? params.targets
    : [...params.targets].sort((left, right) => left.seq - right.seq);
  const resolved = new Set<string>();
  for (let start = 0; start < targets.length;) {
    throwIfAborted(params.signal);
    let end = start + 1;
    if (params.pageSize !== undefined) {
      while (end < targets.length && targets[end]!.seq - targets[start]!.seq < params.pageSize) end++;
    }
    const targetIds = new Set<string>();
    for (let i = start; i < end; i += 1) targetIds.add(targets[i]!.messageId);
    const page = await params.fetchPage(targets[start]!.seq - 1, params.signal, targetIds);
    throwIfAborted(params.signal);
    // Without a caller page budget, reuse the actual fetched range. No core limit
    // competes with the owning HTTP reader's paging policy.
    if (params.pageSize === undefined && page.messages.length > 0) {
      let through = -1;
      for (let i = 0; i < page.messages.length; i += 1) {
        const seq = page.messages[i]!.seq;
        if (seq > through) through = seq;
      }
      while (end < targets.length && targets[end]!.seq <= through) targetIds.add(targets[end++]!.messageId);
    }
    const acknowledged = await params.onPage?.(page.messages, targetIds);
    throwIfAborted(params.signal);
    if (acknowledged !== undefined) {
      for (const id of acknowledged) {
        if (targetIds.has(id)) resolved.add(id);
      }
    } else {
      for (let i = 0; i < page.messages.length; i += 1) {
        const id = page.messages[i]!.id;
        if (targetIds.has(id)) resolved.add(id);
      }
    }
    params.onResolvedMessageIds?.(resolved);
    start = end;
  }
  return resolved;
}
