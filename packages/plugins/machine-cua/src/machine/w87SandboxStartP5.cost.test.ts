import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PluginExecSpawnRequest, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCuaNativeClient } from './nativeClient.js';

function ok(stdout = new Uint8Array(), exitCode = 0): PluginProcessResult {
  return {
    termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
    stdout,
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}
const text = (value: string) => new TextEncoder().encode(value);

describe('W87 Cua execGuest empty-stdin spawn cost contract', () => {
  it('executes empty-stdin commands in 1 cua spawn with /dev/null instead of 4 spawns', async () => {
    const requests: PluginExecSpawnRequest[] = [];
    const native = createCuaNativeClient({
      executable: { kind: 'systemTool', id: 'cua' },
      exec: {
        async run(request) {
          requests.push(request);
          const args = request.args ?? [];
          const command = args.at(-1) ?? '';
          if (command.startsWith('mktemp -d')) return ok(text('/tmp/happier-cua.empty\n'));
          if (args.includes('cp')) return ok(text(JSON.stringify({ direction: 'upload', size: 0, sha256: createHash('sha256').update(new Uint8Array()).digest('hex') })));
          return ok(text('done'), 0);
        },
      },
    });
    const out = await native.execGuest('local:owned', ['happier', '--version'], new Uint8Array(0));
    expect(out.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.args?.at(-1)).toContain('< /dev/null');
  });

  it('preserves 0700 private file transfer and cleanup for non-empty stdin', async () => {
    const requests: PluginExecSpawnRequest[] = [];
    const bytes = text('secret-payload');
    const native = createCuaNativeClient({
      executable: { kind: 'systemTool', id: 'cua' },
      exec: {
        async run(request) {
          requests.push(request);
          const args = request.args ?? [];
          const command = args.at(-1) ?? '';
          if (command.startsWith('mktemp -d')) return ok(text('/tmp/happier-cua.secret\n'));
          if (args.includes('cp')) return ok(text(JSON.stringify({ direction: 'upload', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })));
          return ok(text('ok'), 0);
        },
      },
    });
    const out = await native.execGuest('local:owned', ['cat'], bytes);
    expect(out.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
    expect(requests).toHaveLength(4);
  });
});
