import { readProviderEventText, readProviderUserMessageClientId, readProviderUserMessageContent } from '../wire/fields.js';
import { projectCodexAppServerToolEventsFromNotification } from './toolEvents.js';
import { stripCodexCitationMarkers } from '../../../assistantText.js';
import { isCodexHarnessUserRecord } from '../../../rollout/projection/harnessRecord.js';
import type { CodexProjectedRolloutEvent } from '../../../rollout/projection/messages.js';

export function codexNativeHistoryItemNotification(item: Readonly<Record<string, unknown>>): 'item/started' | 'item/completed' {
  return item.status === 'inProgress' ? 'item/started' : 'item/completed';
}

/**
 * Projects one native history item, or returns `null` for a shape this version
 * cannot project (a newer item family or unsupported content). The caller retains a safe placeholder
 * and reports an unsupported-record diagnostic, as the rollout path does,
 * so one unknown item never fails the whole transcript page.
 */
export function projectCodexNativeHistoryItem(item: Readonly<Record<string, unknown>>): CodexProjectedRolloutEvent[] | null {
  if (item.type === 'userMessage') {
    const content = readProviderUserMessageContent({ item });
    if (!content) return null;
    if (!content.nativeContent && isCodexHarnessUserRecord(content.text)) return [];
    const clientId = readProviderUserMessageClientId({ item });
    return [{ type: 'user-text', ...content, ...(clientId ? { clientId } : {}) }];
  }
  if (item.type === 'agentMessage') {
    const nativeText = readProviderEventText({ item }, ['text', 'message']);
    if (nativeText === null) return null;
    const text = stripCodexCitationMarkers(nativeText);
    return text ? [{ type: 'assistant-text', text, sidechainId: null }] : [];
  }
  // A tool still running has no result yet. Its call keeps the same place when the result follows.
  const method = codexNativeHistoryItemNotification(item);
  const events = projectCodexAppServerToolEventsFromNotification({ method, notificationParams: { item } });
  if (events.length) return events;
  if (item.type === 'reasoning' || item.type === 'hookPrompt' || item.type === 'contextCompaction') return [];
  return null;
}
