import { asRecord, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';
import { classifyOpenCodeMessageForProjection } from './transcript/projection/index.js';

export function readOpenCodeV1CompactionHistory(messages: readonly unknown[], sessionId: string | null) {
  const requests = new Set<string>();
  const continuations = new Map<string, string>();
  const summaryErrors = new Map<string, unknown>();
  let prompt: Readonly<{ id: string; parts: readonly unknown[] }> | undefined;
  let request: Readonly<{ id: string; overflow: boolean }> | undefined;
  let summarySucceeded = false;

  for (const message of messages) {
    const projection = classifyOpenCodeMessageForProjection(message);
    const { info, messageId } = projection;
    if (!messageId || readNonBlankOpaqueIdentifier(info?.sessionID) !== sessionId) continue;
    if (projection.kind === 'compaction_internal' && prompt && request && info?.parentID === request.id) {
      summarySucceeded = info.finish === 'stop' && info.error == null;
      if (info.error != null) summaryErrors.set(prompt.id, info.error);
      continue;
    }
    if (projection.kind !== 'user_transcript') continue;
    const rawParts = asRecord(message)?.parts;
    const parts: readonly unknown[] = Array.isArray(rawParts) ? rawParts : [];
    const compaction = parts.map(asRecord).find(part => part?.type === 'compaction' && part.auto === true);
    if (compaction && prompt) {
      requests.add(messageId);
      request = { id: messageId, overflow: compaction.overflow === true };
      summarySucceeded = false;
      continue;
    }

    // V1 can replay the previous user text verbatim after overflow, without a synthetic marker.
    // Require the completed summary belonging to that automatic request before folding the copy.
    if (prompt && request && parts.length > 0) {
      const originalParts = prompt.parts;
      const synthetic = parts.every(part => asRecord(part)?.type === 'text' && asRecord(part)?.synthetic === true);
      const copiedText = request.overflow && summarySucceeded && parts.length === originalParts.length
        && parts.every((rawPart, index) => {
          const part = asRecord(rawPart);
          const original = asRecord(originalParts[index]);
          return part?.type === 'text' && typeof part.text === 'string'
            && original?.type === 'text' && part.text === original.text;
        });
      if (synthetic || copiedText) {
        continuations.set(messageId, prompt.id);
        request = undefined;
        continue;
      }
    }
    prompt = { id: messageId, parts };
    request = undefined;
  }
  return { requests, continuations, summaryErrors };
}
