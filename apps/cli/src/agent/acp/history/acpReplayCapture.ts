import { isDeepStrictEqual } from 'node:util';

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
  private toolCalls = new Map<string, Extract<AcpReplayEvent, { type: 'tool_result' }> | undefined>();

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
    this.toolCalls.set(toolCallId, undefined);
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

    if (kind !== 'tool_call' && kind !== 'tool_call_update') return;
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : '';
    if (!toolCallId) return;

    if (kind === 'tool_call') {
      this.pushToolCall(update, toolCallId, update.rawInput, transport);
    } else if (!this.toolCalls.has(toolCallId)) {
      // Some providers only send updates. Seed the call before recording its result.
      const rawInput = update.rawInput ?? extractAcpMediaContentBlocks(update.content, {
        originSource: 'tool-output', toolCallId,
      }).contentWithoutMedia;
      this.pushToolCall(update, toolCallId, rawInput, transport);
    }

    const status = typeof update.status === 'string' ? update.status : undefined;
    const terminal = status === 'completed' || status === 'error' || status === 'failed' || status === 'cancelled';
    const { rawOutput, content } = update;
    if (!terminal && (kind === 'tool_call' || rawOutput === undefined)) return;

    const resolvedOutput = terminal ? extractToolOutput(update) : undefined;
    const result = {
      type: 'tool_result' as const, toolCallId, status, rawOutput, content,
      ...(resolvedOutput !== undefined && !Object.is(resolvedOutput, rawOutput ?? content ?? null)
        ? { resolvedOutput } : {}),
    };
    if (terminal) {
      const previous = this.toolCalls.get(toolCallId);
      if (previous && isDeepStrictEqual(previous, result)) return;
      this.toolCalls.set(toolCallId, result);
    }
    this.flushMessage();
    this.events.push(result);
  }

  finalize(): AcpReplayEvent[] {
    this.flushMessage();
    return this.events.slice();
  }
}
