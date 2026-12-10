import { isRecord } from '@happier-dev/plugin-sdk';

import type { KiloCloudFrame } from './cloudCli.js';

/** Projects root-session assistant text from the Cloud feed for the exact submitted prompt. */
export function createKiloCloudTextObserver(
  sessionId: string,
  parentId: string,
  publish: (messageId: string, text: string) => void,
) {
  const messages = new Set<string>();
  const textParts = new Map<string, string>();

  function append(messageId: string, partId: string, text: string, snapshot: boolean) {
    if (!messages.has(messageId)) return;
    const key = `${messageId}/${partId}`;
    const previous = textParts.get(key) ?? '';
    if (snapshot && !text.startsWith(previous)) return;
    const delta = snapshot ? text.slice(previous.length) : text;
    if (!delta) return;
    textParts.set(key, previous + delta);
    publish(messageId, delta);
  }

  return ({ streamEventType, data }: KiloCloudFrame) => {
    if (streamEventType !== 'kilocode' || !isRecord(data) || !isRecord(data.properties)) return;
    const props = data.properties;
    switch (data.type) {
      case 'message.updated': {
        const info = props.info;
        if (isRecord(info) && info.sessionID === sessionId && info.parentID === parentId
          && info.role === 'assistant' && typeof info.id === 'string') messages.add(info.id);
        break;
      }
      case 'message.part.updated': {
        const part = props.part;
        if (isRecord(part) && part.sessionID === sessionId && part.type === 'text'
          && typeof part.messageID === 'string' && typeof part.id === 'string' && typeof part.text === 'string') {
          append(part.messageID, part.id, part.text, true);
        }
        break;
      }
      case 'message.part.delta':
        if (props.sessionID === sessionId && props.field === 'text' && typeof props.messageID === 'string'
          && typeof props.partID === 'string' && typeof props.delta === 'string') {
          append(props.messageID, props.partID, props.delta, false);
        }
        break;
      case 'conversation.message.updated': {
        const message = props.message;
        if (props.sessionID === sessionId && props.parentID === parentId && isRecord(message)
          && message.type === 'assistant' && typeof message.id === 'string') messages.add(message.id);
        break;
      }
      case 'conversation.event': {
        const event = props.event;
        if (props.sessionID !== sessionId || !isRecord(event) || !isRecord(event.data)) break;
        const { assistantMessageID, ordinal, delta, text } = event.data;
        if (typeof assistantMessageID !== 'string' || typeof ordinal !== 'number') break;
        if (event.type === 'session.text.delta' && typeof delta === 'string') {
          append(assistantMessageID, String(ordinal), delta, false);
        } else if (event.type === 'session.text.ended' && typeof text === 'string') {
          append(assistantMessageID, String(ordinal), text, true);
        }
        break;
      }
    }
  };
}
