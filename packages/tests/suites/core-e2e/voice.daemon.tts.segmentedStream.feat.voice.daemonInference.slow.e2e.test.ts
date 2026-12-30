import { afterAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    DaemonVoiceInferenceModelsInstallResponseSchema,
    DaemonVoiceInferenceStatusResponseSchema,
    DaemonVoiceInferenceTtsStreamAckResponseSchema,
    DaemonVoiceInferenceTtsStreamNextResponseSchema,
    DaemonVoiceInferenceTtsStreamStartResponseSchema,
    KOKORO_DEFAULT_TTS_PACK_ID,
} from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { ensureCliSharedDepsBuilt } from '../../src/testkit/process/cliDist';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { createTestAccountMachineRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { startSherpaModelManifestServer } from '../../src/testkit/voice/sherpaModelManifestServer';

const run = createRunDirs({ runLabel: 'core' });

async function createFakeVoiceInferenceRuntimeModule(filePath: string): Promise<void> {
    await writeFile(
        filePath,
        [
            'export const voiceInferenceRuntimeEngine = {',
            '    warmModel: async () => {},',
            '    synthesizeTts: async (input) => {',
            "        const voice = input.voiceId ?? 'none';",
            "        const speed = input.speed ?? 'none';",
            "        return { bytes: Buffer.from(`tts:${input.text}:${voice}:${speed}`), output: input.output, name: 'segment.wav' };",
            '    },',
            "    transcribeAudio: async () => ({ text: 'unused', language: 'en' }),",
            '};',
            '',
        ].join('\n'),
        'utf8',
    );
}

describe('core e2e: daemon segmented TTS stream', () => {
    let server: StartedServer | null = null;
    let daemon: StartedDaemon | null = null;
    let manifestServer: Server | null = null;

    afterAll(async () => {
        await daemon?.stop().catch(() => {});
        await server?.stop().catch(() => {});
        await new Promise<void>((resolveStop) => manifestServer?.close(() => resolveStop()) ?? resolveStop());
    });

    it('delivers daemon TTS segments over RPC and gates completion on playback ack', async () => {
        const testDir = run.testDir('voice-daemon-tts-segmented-stream');
        const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
        const runtimeModulePath = resolve(join(testDir, 'voice-inference-runtime-override.mjs'));
        const ttsPackId = KOKORO_DEFAULT_TTS_PACK_ID;

        await mkdir(daemonHomeDir, { recursive: true });
        await createFakeVoiceInferenceRuntimeModule(runtimeModulePath);

        const manifest = await startSherpaModelManifestServer(ttsPackId);
        manifestServer = manifest.server;

        server = await startServerLight({ testDir, dbProvider: 'sqlite' });
        const auth = await createTestAuth(server.baseUrl);
        const seeded = await seedCliAuthForTestAccount({
            cliHome: daemonHomeDir,
            serverUrl: server.baseUrl,
            auth,
            mode: 'dataKey',
        });

        const daemonEnv: NodeJS.ProcessEnv = {
            ...process.env,
            CI: '1',
            HAPPIER_VARIANT: 'dev',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_HOME_DIR: daemonHomeDir,
            HAPPIER_SERVER_URL: server.baseUrl,
            HAPPIER_WEBAPP_URL: server.baseUrl,
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            HAPPIER_MODEL_PACK_MANIFESTS: JSON.stringify({
                [ttsPackId]: manifest.manifestUrl,
            }),
            HAPPIER_VOICE_INFERENCE_RUNTIME_MODULE: pathToFileURL(runtimeModulePath).href,
        };

        await ensureCliSharedDepsBuilt({ testDir, env: daemonEnv }, { skipSourceFreshnessCheck: true });
        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: daemonHomeDir,
            env: daemonEnv,
        });

        const machineRpc = createTestAccountMachineRpcClient({ auth, token: seeded.token, serverUrl: server.baseUrl });

        await waitFor(async () => {
            const raw = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS}`, {}, 30_000);
            const parsed = DaemonVoiceInferenceStatusResponseSchema.parse(
                unwrapDataKeyRpcResult(raw, 'daemon voice inference status'),
            );
            return parsed.ok === true;
        }, {
            timeoutMs: 60_000,
            context: 'daemon voice inference status ready',
        });

        const install = DaemonVoiceInferenceModelsInstallResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL}`,
                    { packId: ttsPackId },
                    120_000,
                ),
                'daemon voice inference TTS model install',
            ),
        );
        if (!install.ok) {
            throw new Error(`daemon voice inference TTS model install failed: ${install.errorCode} (${install.error})`);
        }
        expect(install.model.packId).toBe(ttsPackId);
        expect(install.model.installState).toBe('installed');

        const started = DaemonVoiceInferenceTtsStreamStartResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START}`,
                    {
                        requestId: 'tts-stream-e2e',
                        text: 'First sentence. Second sentence.',
                        packId: ttsPackId,
                        voiceId: 'af_heart',
                        speed: 1,
                        output: { codec: 'wav', mimeType: 'audio/wav' },
                        prefetchDepth: 1,
                    },
                    30_000,
                ),
                'daemon segmented TTS stream start',
            ),
        );
        expect(started).toMatchObject({
            ok: true,
            requestId: 'tts-stream-e2e',
            segmentCount: 2,
            output: { codec: 'wav', mimeType: 'audio/wav' },
        });
        if (started.ok !== true) {
            throw new Error('daemon segmented TTS stream start failed');
        }

        const first = DaemonVoiceInferenceTtsStreamNextResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT}`,
                    { streamId: started.streamId, generation: started.generation },
                    30_000,
                ),
                'daemon segmented TTS first next',
            ),
        );
        expect(first.ok).toBe(true);
        if (first.ok !== true || first.event.type !== 'segment') {
            throw new Error('daemon segmented TTS first segment missing');
        }
        expect(first.event.segmentIndex).toBe(0);
        expect(first.event.text).toBe('First sentence.');
        expect(first.event.isLastSegment).toBe(false);
        expect(Buffer.from(first.event.audio.contentBase64, 'base64').toString('utf8')).toBe('tts:First sentence.:af_heart:1');

        const firstAck = DaemonVoiceInferenceTtsStreamAckResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK}`,
                    {
                        streamId: started.streamId,
                        generation: started.generation,
                        segmentId: first.event.segmentId,
                        segmentIndex: first.event.segmentIndex,
                    },
                    30_000,
                ),
                'daemon segmented TTS first ack',
            ),
        );
        expect(firstAck).toMatchObject({ ok: true, ackedSegmentIndex: 0, complete: false });

        const second = DaemonVoiceInferenceTtsStreamNextResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT}`,
                    { streamId: started.streamId, generation: started.generation },
                    30_000,
                ),
                'daemon segmented TTS second next',
            ),
        );
        expect(second.ok).toBe(true);
        if (second.ok !== true || second.event.type !== 'segment') {
            throw new Error('daemon segmented TTS second segment missing');
        }
        expect(second.event.segmentIndex).toBe(1);
        expect(second.event.text).toBe('Second sentence.');
        expect(second.event.isLastSegment).toBe(true);
        expect(Buffer.from(second.event.audio.contentBase64, 'base64').toString('utf8')).toBe('tts:Second sentence.:af_heart:1');

        const finalAck = DaemonVoiceInferenceTtsStreamAckResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK}`,
                    {
                        streamId: started.streamId,
                        generation: started.generation,
                        segmentId: second.event.segmentId,
                        segmentIndex: second.event.segmentIndex,
                    },
                    30_000,
                ),
                'daemon segmented TTS final ack',
            ),
        );
        expect(finalAck).toMatchObject({ ok: true, ackedSegmentIndex: 1, complete: true });

        const afterComplete = DaemonVoiceInferenceTtsStreamNextResponseSchema.parse(
            unwrapDataKeyRpcResult(
                await machineRpc.call(
                    `${seeded.machineId}:${RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT}`,
                    { streamId: started.streamId, generation: started.generation },
                    30_000,
                ),
                'daemon segmented TTS next after completion',
            ),
        );
        expect(afterComplete).toMatchObject({ ok: false, errorCode: 'stream_not_found' });
    }, 420_000);
});
