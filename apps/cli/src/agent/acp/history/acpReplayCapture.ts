import type { TransportHandler } from '@/agent/transport';
import { buildAcpToolNameResolverInput } from '../toolCalls/toolNameResolverInput';
import type { SessionUpdate } from '../updates/types';
import { extractTextFromContentBlock, extractToolOutput } from '../updates/content';
import { extractAcpMediaContentBlocks } from '../media/extractAcpMediaContentBlocks';

export type AcpReplayEvent =
  | { type: 'message'; role: 'user' | 'agent'; text: string; content?: readonly unknown[] }
  | {
      type: 'tool_call';
      toolCallId: string;
      title?: string;
      kind?: string;
      toolName?: string;
      rawInput?: unknown;
      resolvedInput?: Readonly<Record<string, unknown>>;
    }
  | {
      type: 'tool_result';
      toolCallId: string;
      status?: string;
      rawOutput?: unknown;
      resolvedOutput?: unknown;
      content?: unknown;
    };

export class AcpReplayCapture {
  private currentRole: 'user' | 'agent' | null = null;
  private currentText = '';
  private currentContent: unknown[] = [];
  private events: AcpReplayEvent[] = [];
  private seenToolCallIds = new Set<string>();

  private flushMessage(): void {
    if (!this.currentRole) return;
    const role = this.currentRole;
    const text = this.currentText;
    const content = this.currentContent;
    this.currentRole = null;
    this.currentText = '';
    this.currentContent = [];
    if (text.trim().length === 0 && content.length === 0) return;
    this.events.push({ type: 'message', role, text, ...(content.length ? { content } : {}) });
  }

  private pushMessage(role: 'user' | 'agent', content: unknown): void {
    if (this.currentRole && this.currentRole !== role) {
      this.flushMessage();
    }
    if (!this.currentRole) {
      this.currentRole = role;
      this.currentText = '';
    }
    for (const block of Array.isArray(content) ? content : [content]) {
      const text = extractTextFromContentBlock(block);
      if (text !== null) this.currentText += text;
      else if (block !== undefined && block !== null) this.currentContent.push(block);
    }
  }

  private pushToolCall(update: SessionUpdate, toolCallId: string, rawInput: unknown, transport?: TransportHandler): void {
    this.flushMessage();
    this.seenToolCallIds.add(toolCallId);
    const title = typeof update.title === 'string' ? update.title : undefined;
    const kind = typeof update.kind === 'string' ? update.kind : undefined;
    const baseName = kind ?? title ?? 'other';
    const resolved = transport?.determineToolName?.(baseName, toolCallId,
      buildAcpToolNameResolverInput(rawInput, title, kind, update._meta), {
        nativeToolName: baseName, recentPromptHadChangeTitle: false, toolCallCountSincePrompt: 0,
      });
    const toolName = typeof resolved === 'string' ? resolved : resolved?.toolName;
    const resolvedInput = typeof resolved === 'string' ? undefined : resolved?.input;
    this.events.push({
      type: 'tool_call',
      toolCallId, title, kind, rawInput,
      ...(toolName && toolName !== baseName ? { toolName } : {}),
      ...(resolvedInput && resolvedInput !== rawInput ? { resolvedInput } : {}),
    });
  }

  handleUpdate(update: SessionUpdate, transport?: TransportHandler): void {
    const kind = String(update.sessionUpdate || '');
    if (kind === 'user_message_chunk') {
      this.pushMessage('user', update.content);
      return;
    }
    if (kind === 'agent_message_chunk') {
      this.pushMessage('agent', update.content);
      return;
    }

    if (kind === 'tool_call') {
      const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : '';
      if (toolCallId) this.pushToolCall(update, toolCallId, update.rawInput, transport);
      return;
    }

    if (kind === 'tool_call_update') {
      const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : '';
      if (!toolCallId) return;
      const status = typeof update.status === 'string' ? update.status : undefined;
      // Some ACP providers never send an explicit tool_call event, only tool_call_update. When we see
      // the first update for a toolCallId, seed a synthetic tool_call so downstream consumers (history
      // import, UI normalization) have enough context to associate tool results to tool names.
      if (!this.seenToolCallIds.has(toolCallId)) {
        const rawInput = update.rawInput ?? extractAcpMediaContentBlocks(update.content, {
          originSource: 'tool-output', toolCallId,
        }).contentWithoutMedia;
        this.pushToolCall(update, toolCallId, rawInput, transport);
      }
      const rawOutput = update.rawOutput;
      const content = update.content;
      // Only record results when status indicates completion/error or when rawOutput is present.
      const terminal = status === 'completed' || status === 'error' || status === 'failed' || status === 'cancelled';
      if (terminal || rawOutput !== undefined) {
        this.flushMessage();
        const resolvedOutput = terminal ? extractToolOutput(update) : undefined;
        this.events.push({
          type: 'tool_result', toolCallId, status, rawOutput, content,
          ...(resolvedOutput !== undefined && !Object.is(resolvedOutput, rawOutput ?? content ?? null)
            ? { resolvedOutput } : {}),
        });
      }
      return;
    }
  }

  finalize(): AcpReplayEvent[] {
    this.flushMessage();
    return this.events.slice();
  }
}
