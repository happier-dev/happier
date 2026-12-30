import { asRecord, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';
import { classifyOpenCodeMessageForProjection } from './transcript/projection/index.js';

type Prompt = Readonly<{ id: string; parts: readonly unknown[] }>;

function matchesOverflowReplay(parts: readonly unknown[], original: Prompt): boolean {
  return parts.length === original.parts.length && parts.every((rawPart, index) => {
    const part = asRecord(rawPart);
    const originalPart = asRecord(original.parts[index]);
    if (part?.type !== 'text' || typeof part.text !== 'string') return false;
    if (originalPart?.type === 'text') return part.text === originalPart.text;
    return originalPart?.type === 'file'
      && typeof originalPart.mime === 'string' && typeof originalPart.filename === 'string'
      && part.text === `[Attached ${originalPart.mime}: ${originalPart.filename}]`;
  });
}

export function readOpenCodeV1CompactionHistory(messages: readonly unknown[], sessionId: string | null) {
  const requests = new Set<string>();
  const continuations = new Map<string, string>();
  const summaryErrors = new Map<string, unknown>();
  const directlyCompletedPrompts = new Set<string>();
  let prompt: Prompt | undefined;
  let interruptedPrompt: Prompt | undefined;
  let request: Readonly<{ id: string; overflow: boolean }> | undefined;
  let summarySucceeded = false;

  for (const message of messages) {
    const projection = classifyOpenCodeMessageForProjection(message);
    const { info, messageId } = projection;
    if (!messageId || readNonBlankOpaqueIdentifier(info?.sessionID) !== sessionId) continue;
    if (projection.kind === 'compaction_internal' && prompt) {
      const succeeded = info?.finish === 'stop' && info.error == null;
      if (succeeded && info?.parentID === prompt.id) directlyCompletedPrompts.add(prompt.id);
      // After an interrupted overflow, the next prompt can parent the retry summary directly.
      if (interruptedPrompt && !request && info?.parentID === prompt.id) {
        request = { id: prompt.id, overflow: true };
        summarySucceeded = false;
      }
      if (request && info?.parentID === request.id) {
        summarySucceeded = succeeded;
        if (info.error != null) summaryErrors.set(prompt.id, info.error);
      }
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

    // V1 can replay the previous user content without a synthetic marker after overflow.
    if (prompt && request && parts.length > 0) {
      const synthetic = parts.every(part => asRecord(part)?.type === 'text' && asRecord(part)?.synthetic === true);
      const copiedText = request.overflow && summarySucceeded
        && (matchesOverflowReplay(parts, prompt) || (request.id === prompt.id && interruptedPrompt
          && matchesOverflowReplay(parts, interruptedPrompt)));
      if (synthetic || copiedText) {
        continuations.set(messageId, prompt.id);
        request = undefined;
        continue;
      }
    }
    interruptedPrompt = prompt && request?.overflow && asRecord(summaryErrors.get(prompt.id))?.name === 'MessageAbortedError'
      ? prompt : undefined;
    prompt = { id: messageId, parts };
    request = undefined;
  }
  return { requests, continuations, summaryErrors, directlyCompletedPrompts };
}
