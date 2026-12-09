import { asRecord, readNonBlankOpaqueIdentifier } from './openCodeParsing.js';

type OpenCodeTurnCheckpoint = Readonly<{
  kind: 'opencode_incoming_message_id' | 'opencode_exclusive_message_id';
  messageId: string;
}>;

export function createOpenCodeIncomingTurnCheckpoint(messageId: string): OpenCodeTurnCheckpoint {
  return { kind: 'opencode_incoming_message_id', messageId };
}

export function readOpenCodeTurnCheckpoint(value: unknown): OpenCodeTurnCheckpoint | null {
  const checkpoint = asRecord(value);
  const messageId = readNonBlankOpaqueIdentifier(checkpoint?.messageId);
  const kind = checkpoint?.kind;
  return messageId && (kind === 'opencode_incoming_message_id' || kind === 'opencode_exclusive_message_id')
    ? { kind, messageId }
    : null;
}
