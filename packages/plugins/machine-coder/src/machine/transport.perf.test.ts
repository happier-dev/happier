import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCoderTransport } from './transport.js';

const resource = {
  workspaceId: 'ws-1',
  ownerId: 'u-1',
  ownerName: 'alice',
  workspaceName: 'happier-ws',
  organizationId: 'org-1',
  templateId: 'tpl-1',
  agentName: 'main',
  managedId: 'm-1',
};

const executable = {
  kind: 'managedDependency' as const,
  id: { pluginId: 'happier.machine.coder', localId: 'coder-cli' },
};

describe('machine-coder transport performance cost contracts', () => {
  it('avoids copying clean stdout/stderr buffers and avoids re-encoding the token across repeated exec calls', async () => {
    const stdout = new Uint8Array(64 * 1024).fill(0x61);
    const stderr = new Uint8Array(16 * 1024).fill(0x62);
    const result: PluginProcessResult = {
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout,
      stderr,
      stdoutTruncated: false,
      stderrTruncated: false,
    };

    const exec: Pick<ExecService, 'run'> = {
      run: async () => result,
    };

    const token = 'coder-super-secret-token-value';
    const transport = createCoderTransport({
      exec,
      executable,
      signal: new AbortController().signal,
      endpoint: 'https://coder.example.test',
      token,
    });

    let fullUint8BufferCopies = 0;
    let tokenStringEncodes = 0;
    const realBufferFrom = Buffer.from;
    const spy = vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args.length === 1 && args[0] instanceof Uint8Array && args[0].byteLength >= 1024) {
        fullUint8BufferCopies += 1;
      }
      if (args[0] === token) {
        tokenStringEncodes += 1;
      }
      return (realBufferFrom as (...params: unknown[]) => Buffer)(...args);
    }) as typeof Buffer.from);

    try {
      for (let i = 0; i < 10; i += 1) {
        const res = await transport.exec({ resource, argv: ['echo', 'ok'] });
        expect(Buffer.from(res.stdoutBase64, 'base64').byteLength).toBe(stdout.byteLength);
        expect(Buffer.from(res.stderrBase64, 'base64').byteLength).toBe(stderr.byteLength);
      }

      // BEFORE: 20 full-buffer copies (10 stdout + 10 stderr) and 20 token Buffer.from(string) encodes.
      // AFTER: 0 full-buffer copies and 0 per-exec token encodes.
      expect(fullUint8BufferCopies).toBe(0);
      expect(tokenStringEncodes).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('reuses a hoisted [redacted] replacement buffer across 50 secret occurrences while preserving binary bytes', async () => {
    const token = 'secret-token-xyz';
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < 50; i += 1) {
      chunks.push(new Uint8Array([0xff, 0x00, i & 0xff]), new TextEncoder().encode(token));
    }
    const totalLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const stdout = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      stdout.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const transport = createCoderTransport({
      exec: {
        run: async () => ({
          termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
          stdout,
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        }),
      },
      executable,
      signal: new AbortController().signal,
      endpoint: 'https://coder.example.test',
      token,
    });

    let redactedAllocs = 0;
    const realBufferFrom = Buffer.from;
    const spy = vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args[0] === '[redacted]') redactedAllocs += 1;
      return (realBufferFrom as (...params: unknown[]) => Buffer)(...args);
    }) as typeof Buffer.from);

    try {
      const res = await transport.exec({ resource, argv: ['dump'] });
      const decoded = Buffer.from(res.stdoutBase64, 'base64');
      expect(decoded.includes(Buffer.from(token))).toBe(false);
      // Every occurrence replaced with [redacted] and leading binary marker preserved.
      expect(decoded[0]).toBe(0xff);
      expect(decoded[1]).toBe(0x00);
      expect(decoded.toString('latin1').split('[redacted]').length - 1).toBe(50);
      expect(redactedAllocs).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
