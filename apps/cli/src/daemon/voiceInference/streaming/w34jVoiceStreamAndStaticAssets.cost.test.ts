import * as fsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
  PluginHostedWebSecurityPolicyV1Schema,
  PluginUiArtifactDigestV1Schema,
} from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsMetrics = vi.hoisted(() => ({
  appendFileCalls: 0,
  writeFileCalls: 0,
  openCalls: 0,
  activeReadFiles: 0,
  maxConcurrentReadFiles: 0,
  readFileDelayMs: 0,
  trackReadFilePrefix: null as string | null,
  trackStreamPrefix: null as string | null,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    appendFile: async (...args: Parameters<typeof actual.appendFile>) => {
      const target = String(args[0]);
      if (fsMetrics.trackStreamPrefix && target.startsWith(fsMetrics.trackStreamPrefix)) {
        fsMetrics.appendFileCalls += 1;
      }
      return await actual.appendFile(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const target = String(args[0]);
      if (fsMetrics.trackStreamPrefix && target.startsWith(fsMetrics.trackStreamPrefix)) {
        fsMetrics.writeFileCalls += 1;
      }
      return await actual.writeFile(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const target = String(args[0]);
      if (fsMetrics.trackStreamPrefix && target.startsWith(fsMetrics.trackStreamPrefix)) {
        fsMetrics.openCalls += 1;
      }
      return await actual.open(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]);
      if (fsMetrics.trackReadFilePrefix && target.startsWith(fsMetrics.trackReadFilePrefix)) {
        fsMetrics.activeReadFiles += 1;
        fsMetrics.maxConcurrentReadFiles = Math.max(fsMetrics.maxConcurrentReadFiles, fsMetrics.activeReadFiles);
        try {
          if (fsMetrics.readFileDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, fsMetrics.readFileDelayMs));
          }
          return await actual.readFile(...args);
        } finally {
          fsMetrics.activeReadFiles -= 1;
        }
      }
      return await actual.readFile(...args);
    },
  };
});

import { createVoiceInferenceSpeechStreamManager } from './voiceInferenceSpeechStreamManager';
import { startHostedWebStaticAssetServer } from '@/daemon/local/services/plugins/staticAssets/server';

const tempDirs: string[] = [];

afterEach(async () => {
  fsMetrics.appendFileCalls = 0;
  fsMetrics.writeFileCalls = 0;
  fsMetrics.openCalls = 0;
  fsMetrics.activeReadFiles = 0;
  fsMetrics.maxConcurrentReadFiles = 0;
  fsMetrics.readFileDelayMs = 0;
  fsMetrics.trackReadFilePrefix = null;
  fsMetrics.trackStreamPrefix = null;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('W34-J Pass 5 CLI cost contracts (Voice STT Stream & Static Assets Server)', () => {
  it('keeps one open WAV FileHandle across 120 upload_bridge PCM frames instead of N+2 open/close cycles', async () => {
    const streamRoot = await mkdtemp(join(tmpdir(), 'happier-w34j-stt-stream-'));
    tempDirs.push(streamRoot);
    fsMetrics.trackStreamPrefix = streamRoot;

    let observedWavBytes: Buffer | null = null;
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot,
      voiceInferenceWorker: {
        transcribeAudio: async ({ filePath }) => {
          observedWavBytes = await readFile(filePath);
          return { requestId: 'req-1', text: 'hello world', language: 'en', modelPackId: 'pack-1' };
        },
      },
    });

    try {
      const started = await manager.start({
        requestId: 'req-1',
        packId: 'pack-1',
        language: 'en',
        streamingMode: 'upload_bridge',
        format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error('expected stream start');

      const chunkSize = 640; // 20ms @ 16kHz PCM16
      const totalChunks = 120;
      for (let seq = 0; seq < totalChunks; seq += 1) {
        const pcm = new Uint8Array(chunkSize);
        pcm[0] = seq & 0xff;
        pcm[1] = (seq >> 8) & 0xff;
        const appended = await manager.appendPcm16Bytes({
          streamId: started.streamId,
          generation: started.generation,
          seq,
          pcm16Bytes: pcm,
        });
        expect(appended.ok).toBe(true);
      }

      const finished = await manager.finish({
        streamId: started.streamId,
        generation: started.generation,
        finalSeq: totalChunks - 1,
      });
      expect(finished.ok).toBe(true);

      // Verify exact WAV header & payload integrity (44-byte RIFF header + 120*640 PCM bytes).
      expect(observedWavBytes).not.toBeNull();
      const wav = observedWavBytes!;
      const expectedDataBytes = totalChunks * chunkSize;
      expect(wav.byteLength).toBe(44 + expectedDataBytes);
      expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(wav.readUInt32LE(4)).toBe(36 + expectedDataBytes);
      expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
      expect(wav.subarray(36, 40).toString('ascii')).toBe('data');
      expect(wav.readUInt32LE(40)).toBe(expectedDataBytes);
      expect(wav[44]).toBe(0);
      expect(wav[44 + (totalChunks - 1) * chunkSize]).toBe(totalChunks - 1);

      // Cost contract:
      // BEFORE: 1 writeFile + 120 appendFile + 1 open(r+) = 122 file opens/closes.
      // AFTER:  0 writeFile + 0 appendFile + 1 open(wx+) = 1 file open/close.
      const totalFileOpens = fsMetrics.writeFileCalls + fsMetrics.appendFileCalls + fsMetrics.openCalls;
      expect(fsMetrics.appendFileCalls).toBe(0);
      expect(totalFileOpens).toBe(1);
    } finally {
      await manager.dispose();
    }
  });

  it('keeps one open WAV FileHandle across 120 runtime diagnostic PCM frames instead of N+2 open/close cycles', async () => {
    const streamRoot = await mkdtemp(join(tmpdir(), 'happier-w34j-stt-diag-'));
    tempDirs.push(streamRoot);
    fsMetrics.trackStreamPrefix = streamRoot;

    let capturedWavBytes: Buffer | null = null;
    const manager = createVoiceInferenceSpeechStreamManager({
      streamRoot,
      voiceDiagnostics: {
        captureFile: async ({ filePath }) => {
          capturedWavBytes = await readFile(filePath);
          return null;
        },
      },
      voiceInferenceWorker: {
        transcribeAudio: async () => {
          throw new Error('unused');
        },
        createStreamingTranscriptionSession: async () => ({
          modelPackId: 'pack-1',
          appendPcm16: async () => ({ events: [] }),
          finish: async () => ({ text: 'live stream', language: 'en', events: [] }),
          cancel: async () => {},
          close: async () => {},
        }),
      },
    });

    try {
      const started = await manager.start({
        requestId: 'req-diag-1',
        packId: 'pack-1',
        language: 'en',
        streamingMode: 'runtime',
        format: DAEMON_VOICE_INFERENCE_STT_STREAM_PCM_FORMAT,
        diagnostics: {
          captureAllowed: true,
          durationMs: 2400,
          sessionId: 'sess-1',
          authorizationId: 'auth-1',
        },
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error('expected runtime stream start');

      const totalChunks = 120;
      const chunkSize = 320;
      for (let seq = 0; seq < totalChunks; seq += 1) {
        const pcm = new Uint8Array(chunkSize);
        pcm[0] = seq & 0xff;
        const appended = await manager.appendPcm16Bytes({
          streamId: started.streamId,
          generation: started.generation,
          seq,
          pcm16Bytes: pcm,
        });
        expect(appended.ok).toBe(true);
      }

      const finished = await manager.finish({
        streamId: started.streamId,
        generation: started.generation,
        finalSeq: totalChunks - 1,
      });
      expect(finished.ok).toBe(true);
      // Wait for background diagnostic capture promise to read finalized WAV.
      await vi.waitFor(() => {
        expect(capturedWavBytes).not.toBeNull();
      });
      const wav = capturedWavBytes!;
      expect(wav.byteLength).toBe(44 + totalChunks * chunkSize);
      expect(wav.readUInt32LE(40)).toBe(totalChunks * chunkSize);

      const totalFileOpens = fsMetrics.writeFileCalls + fsMetrics.appendFileCalls + fsMetrics.openCalls;
      expect(fsMetrics.appendFileCalls).toBe(0);
      expect(totalFileOpens).toBe(1);
    } finally {
      await manager.dispose();
    }
  });

  it('reads declared static asset files concurrently with bounded parallelism while preserving exact file order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w34j-static-assets-'));
    tempDirs.push(root);

    const declaredFiles: string[] = ['hosted-web/preview-web/index.html'];
    await mkdir(join(root, 'hosted-web/preview-web/assets'), { recursive: true });
    await writeFile(join(root, 'hosted-web/preview-web/index.html'), '<html>ok</html>');
    for (let index = 0; index < 31; index += 1) {
      const rel = `hosted-web/preview-web/assets/chunk-${String(index).padStart(2, '0')}.js`;
      declaredFiles.push(rel);
      await writeFile(join(root, rel), `export const n = ${index};`);
    }

    fsMetrics.trackReadFilePrefix = root;
    fsMetrics.readFileDelayMs = 15;

    let verifiedOrder: string[] = [];
    const server = await startHostedWebStaticAssetServer({
      installedRoot: root,
      assetRootId: 'hosted-web/preview-web',
      entryPath: 'hosted-web/preview-web/index.html',
      files: declaredFiles,
      digest: PluginUiArtifactDigestV1Schema.parse(`sha256:${'b'.repeat(64)}`),
      routeMode: 'pathFallback',
      security: PluginHostedWebSecurityPolicyV1Schema.parse({}),
      sourceMaps: { enabled: false },
      verifyArtifact: ({ files }) => {
        verifiedOrder = files.map((file) => file.relativePath);
        return { ok: true as const };
      },
      preview: {
        pluginId: 'acme.preview',
        contributionId: 'preview-web',
        sessionId: 'session-1',
        machineId: 'machine-1',
        title: 'Preview web',
      },
    });

    try {
      expect(verifiedOrder).toEqual(declaredFiles);
      // BEFORE (serial for-of await): maxConcurrentReadFiles === 1.
      // AFTER (bounded concurrent reads): maxConcurrentReadFiles >= 8 (and <= 16).
      expect(fsMetrics.maxConcurrentReadFiles).toBeGreaterThanOrEqual(8);
      expect(fsMetrics.maxConcurrentReadFiles).toBeLessThanOrEqual(16);
      const response = await fetch(`${server.baseUrl}/assets/chunk-30.js`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('export const n = 30;');
    } finally {
      await server.stop();
    }
  });
});

// Keep fsPromises referenced so TypeScript retains module typing.
void fsPromises;
