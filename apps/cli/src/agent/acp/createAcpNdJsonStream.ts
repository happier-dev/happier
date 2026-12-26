import type { AnyMessage, Stream } from '@agentclientprotocol/sdk';
import { createWriteStream, type WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asRecord, extractToolOutput, readTerminalOutputData } from './updates/content';

// SDK 1.2.1 strips non-standard update.meta. Carry only terminal text through its
// supported _meta field, leaving all standard fields to the SDK's validation.
function preserveTerminalOutput(message: AnyMessage): void {
  if (!message || typeof message !== 'object' || !('method' in message) || message.method !== 'session/update') return;
  const update = asRecord(asRecord(message.params)?.update);
  if (update?.sessionUpdate !== 'tool_call_update' && update?.sessionUpdate !== 'tool_call') return;
  const providerMeta = asRecord(update._meta);
  const standardData = readTerminalOutputData(providerMeta);
  const data = standardData ?? readTerminalOutputData(update.meta);
  if (data === null) return;
  // The SDK also drops output aliases. Keep an explicit result ahead of the metadata fallback.
  if (update.rawOutput === undefined) {
    const output = extractToolOutput({ ...update, rawInput: undefined, input: undefined, content: undefined });
    if (output !== undefined) update.rawOutput = output;
  }
  if (standardData === null) {
    update._meta = { ...providerMeta, terminal_output: { ...asRecord(providerMeta?.terminal_output), data } };
  }
}

export function createAcpNdJsonStream(
  output: WritableStream<Uint8Array>,
  input: ReadableStream<Uint8Array>,
  options?: Readonly<{
    shouldReadMessage?: (message: AnyMessage) => boolean;
    onMessageWriting?: (message: AnyMessage) => void;
    onMessageWritten?: (message: AnyMessage) => void;
  }>,
): Stream {
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();
  const messageCapture: WriteStream | null =
    process.env.HAPPIER_ACP_CAPTURE_IO === '1'
      ? createWriteStream(join(tmpdir(), 'acp.client.messages.raw'), { flags: 'a' })
      : null;

  const readable = new ReadableStream<AnyMessage>({
    async start(controller) {
      let content = '';
      const enqueueLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        const message = JSON.parse(trimmed) as AnyMessage;
        preserveTerminalOutput(message);
        if (options?.shouldReadMessage?.(message) !== false) controller.enqueue(message);
      };
      const reader = input.getReader();
      try {
        // eslint-disable-next-line no-constant-condition
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          content += textDecoder.decode(value, { stream: true });
          const lines = content.split('\n');
          content = lines.pop() || '';
          for (const line of lines) enqueueLine(line);
        }

        content += textDecoder.decode();
        for (const line of content.split('\n')) enqueueLine(line);
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });

  let outputWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  const getOutputWriter = (): WritableStreamDefaultWriter<Uint8Array> => {
    if (outputWriter) return outputWriter;
    outputWriter = output.getWriter();
    return outputWriter;
  };
  const releaseOutputWriter = (): void => {
    if (!outputWriter) return;
    outputWriter.releaseLock();
    outputWriter = null;
  };

  const writer = {
    async write(message: AnyMessage) {
      const content = JSON.stringify(message) + '\n';
      messageCapture?.write(content);
      options?.onMessageWriting?.(message);
      await getOutputWriter().write(textEncoder.encode(content));
      options?.onMessageWritten?.(message);
    },
    async close() {
      const writer = getOutputWriter();
      try {
        await writer.close();
      } finally {
        messageCapture?.end();
        releaseOutputWriter();
      }
    },
    async abort(reason) {
      const writer = getOutputWriter();
      try {
        await writer.abort(reason);
      } finally {
        messageCapture?.end();
        releaseOutputWriter();
      }
    },
    releaseLock() {
      // Intentionally a no-op. ACP SDK reacquires a writer for every message, and
      // some packaged runtimes do not reliably support repeated outer getWriter()
      // churn. We keep one stable writer facade bound to the same underlying
      // child-stdin writer instead.
    },
    get closed() {
      return Promise.resolve(undefined);
    },
    get desiredSize() {
      return null;
    },
    get ready() {
      return Promise.resolve(undefined);
    },
  } as WritableStreamDefaultWriter<AnyMessage>;

  const writable = {
    getWriter() {
      return writer;
    },
    get locked() {
      return false;
    },
    async abort(reason?: unknown) {
      await writer.abort(reason);
    },
    async close() {
      await writer.close();
    },
  } as unknown as WritableStream<AnyMessage>;

  return { readable, writable };
}
