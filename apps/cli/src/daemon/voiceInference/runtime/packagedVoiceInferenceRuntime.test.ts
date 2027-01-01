import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { VoiceInferenceRuntimeSynthesizeInput, VoiceInferenceRuntimeTranscribeInput } from '../voiceInferenceRuntimeTypes';

const spawnMock = vi.hoisted(() => vi.fn());
const ffmpegBoundary = vi.hoisted(() => ({ candidate: null as string | null }));
// Replace package resolution, not the decoder: no test may mutate an installed dependency.
vi.mock('node:module', async importOriginal => {
    const original = await importOriginal<typeof import('node:module')>();
    return { ...original, createRequire: (url: string | URL) => {
        const require = original.createRequire(url);
        return Object.assign((id: string) => id === 'ffmpeg-static' ? ffmpegBoundary.candidate : require(id), require);
    } };
});
const ZIPFORMER_PACK_ID = 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17';
const PUBLIC_ZIPFORMER_PACK_ID = 'dev.happier.fixture.voice.zipformer/zipformer-en-20m';
const ZIPFORMER_SUPPORT_PATHS = [
    'LICENSES/Apache-2.0.txt',
    'LICENSES/GPL-3.0.txt',
    'LICENSES/README.txt',
    'THIRD_PARTY_NOTICES.txt',
] as const;
const PARAKEET_PACK_ID = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8';

function manifestFiles(paths: readonly string[]) {
    return paths.map((path, index) => ({
        path,
        url: `https://models.example.test/${index}`,
        sha256: String(index + 1).repeat(64),
        sizeBytes: 1,
    }));
}

vi.mock('node:child_process', () => ({
    spawn: (...args: unknown[]) => spawnMock(...args),
    execFile: (_path: string, _args: string[], _options: unknown,
        callback: (error: Error | null, stdout: string) => void) => {
        queueMicrotask(() => callback(null, 'ffmpeg version fixture'));
    },
}));

function createMonoPcm16WavBuffer(sampleCount = 8, sampleRate = 16_000): Buffer {
    const dataSize = sampleCount * 2;
    const buffer = Buffer.alloc(44 + dataSize);
    buffer.write('RIFF', 0, 'ascii');
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write('WAVE', 8, 'ascii');
    buffer.write('fmt ', 12, 'ascii');
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36, 'ascii');
    buffer.writeUInt32LE(dataSize, 40);
    for (let index = 0; index < sampleCount; index += 1) {
        buffer.writeInt16LE(index * 128, 44 + (index * 2));
    }
    return buffer;
}

type MockChildProcess = EventEmitter & Readonly<{
    stderr: EventEmitter;
    stdout: EventEmitter;
    kill: () => boolean;
}>;

function createMockChildProcess(): MockChildProcess {
    const child = new EventEmitter() as MockChildProcess;
    Object.assign(child, {
        stderr: new EventEmitter(),
        stdout: new EventEmitter(),
        kill: () => true,
    });
    return child;
}

describe('packagedVoiceInferenceRuntime', () => {
    const tempDirs: string[] = [];

    async function createTempDir(): Promise<string> {
        const dir = await mkdtemp(join(tmpdir(), 'happier-packaged-voice-runtime-'));
        tempDirs.push(dir);
        return dir;
    }

    async function createKokoroFixture(): Promise<VoiceInferenceRuntimeSynthesizeInput> {
        const packDir = await createTempDir();
        const paths = [...ZIPFORMER_SUPPORT_PATHS, 'model.onnx', 'voices.bin', 'tokens.txt', 'espeak-ng-data/en_dict', 'espeak-ng-data/lexicon.txt'];
        await Promise.all([mkdir(join(packDir, 'LICENSES')), mkdir(join(packDir, 'espeak-ng-data'))]);
        await Promise.all(paths.map((path) => writeFile(join(packDir, path), 'fixture', 'utf8')));
        return {
            requestId: 'kokoro-tts',
            text: 'Hello',
            voiceId: null,
            speed: null,
            output: { codec: 'wav', mimeType: 'audio/wav' },
            packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
            packDir,
            manifest: {
                packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                kind: 'tts_sherpa',
                model: 'kokoro',
                version: '2026-04-17',
                files: manifestFiles(paths),
            },
        };
    }

    async function createInputFixture(rootDir: string, overrides?: Partial<VoiceInferenceRuntimeTranscribeInput>): Promise<VoiceInferenceRuntimeTranscribeInput> {
        const filePath = join(rootDir, 'input.webm');
        await writeFile(filePath, Buffer.from('compressed-audio'));
        return {
            requestId: 'stt-1',
            filePath,
            inputMimeType: 'audio/webm;codecs=opus',
            packId: ZIPFORMER_PACK_ID,
            packDir: rootDir,
            manifest: {
                packId: ZIPFORMER_PACK_ID,
                kind: 'stt_sherpa',
                model: 'sherpa',
                version: '2026-04-17',
                files: manifestFiles([
                    'encoder.onnx',
                    'decoder.onnx',
                    'joiner.onnx',
                    'tokens.txt',
                ]),
            },
            language: 'en',
            normalization: {
                inputTransport: 'upload_transfer',
                strategy: 'daemon_decode',
                systemFfmpegAllowed: false,
            },
            ...overrides,
        };
    }

    async function ensureFfmpegBinaryFixture(): Promise<void> {
        const ffmpegBinaryPath = join(await createTempDir(), 'ffmpeg');
        await writeFile(ffmpegBinaryPath, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
        ffmpegBoundary.candidate = ffmpegBinaryPath;
    }

    async function createParakeetFixture(rootDir: string, options?: Readonly<{ omitEncoder?: boolean }>): Promise<VoiceInferenceRuntimeTranscribeInput> {
        const filePath = join(rootDir, 'parakeet-input.wav');
        await Promise.all([
            writeFile(filePath, createMonoPcm16WavBuffer(32, 16_000)),
            options?.omitEncoder ? Promise.resolve() : writeFile(join(rootDir, 'encoder.int8.onnx'), 'encoder', 'utf8'),
            writeFile(join(rootDir, 'decoder.int8.onnx'), 'decoder', 'utf8'),
            writeFile(join(rootDir, 'joiner.int8.onnx'), 'joiner', 'utf8'),
            writeFile(join(rootDir, 'tokens.txt'), 'tokens', 'utf8'),
        ]);
        return {
            requestId: 'parakeet-stt-1',
            filePath,
            inputMimeType: 'audio/wav',
            packId: PARAKEET_PACK_ID,
            packDir: rootDir,
            manifest: {
                packId: PARAKEET_PACK_ID,
                kind: 'stt_sherpa',
                model: PARAKEET_PACK_ID,
                version: '1ab9323565ddb038682214b292f588070a538ce2',
                files: manifestFiles([
                    'encoder.int8.onnx',
                    'decoder.int8.onnx',
                    'joiner.int8.onnx',
                    'tokens.txt',
                ]),
            },
            language: 'en',
            normalization: {
                inputTransport: 'upload_transfer',
                strategy: 'ui_pretranscoded_pcm16_fallback',
                systemFfmpegAllowed: false,
            },
        };
    }

    afterEach(async () => {
        vi.resetModules();
        spawnMock.mockReset();
        ffmpegBoundary.candidate = null;
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        await Promise.all(tempDirs.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true }).catch(() => undefined)));
    });

    it('does not rewrite the resolved package member while preparing encoder fixtures', async () => {
        // A temporary package-boundary sentinel keeps the RED safe even when the actual
        // installed file is hardlinked to the package store or already contains the old stub.
        const installedPath = join(await createTempDir(), 'installed-ffmpeg');
        const bytes = Buffer.from('installed encoder sentinel');
        await writeFile(installedPath, bytes, { mode: 0o700 });
        ffmpegBoundary.candidate = installedPath;
        const mode = (await stat(installedPath)).mode;
        await ensureFfmpegBinaryFixture();
        expect(await readFile(installedPath)).toEqual(bytes);
        expect((await stat(installedPath)).mode).toBe(mode);
    });

    it('transcodes supported compressed audio into a wav path for daemon_decode inputs', async () => {
        const rootDir = await createTempDir();
        const input = await createInputFixture(rootDir);
        await ensureFfmpegBinaryFixture();

        spawnMock.mockImplementation((_command: unknown, args: unknown[]) => {
            const child = createMockChildProcess();
            const spawnArgs = args as string[];
            const outputPath = spawnArgs.at(-1);
            if (!outputPath) {
                throw new Error('expected ffmpeg output path');
            }
            void writeFile(outputPath, createMonoPcm16WavBuffer()).then(() => {
                child.emit('close', 0);
            });
            return child;
        });

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const decoded = await voiceInferenceRuntimeEngine.decodeAudioInput?.(input);

        expect(decoded).toMatchObject({
            inputMimeType: 'audio/wav',
        });
        expect(decoded?.filePath).not.toBe(input.filePath);
        expect(spawnMock).toHaveBeenCalledTimes(1);
        expect(spawnMock.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([
            '-i',
            input.filePath,
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'pcm_s16le',
        ]));
        const decodedBuffer = await readFile(String(decoded?.filePath));
        expect(decodedBuffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(decodedBuffer.subarray(8, 12).toString('ascii')).toBe('WAVE');
    });

    it('keeps the unsupported_codec error shape when the packaged decoder cannot decode the input', async () => {
        const rootDir = await createTempDir();
        const input = await createInputFixture(rootDir, {
            inputMimeType: 'audio/mp4',
        });
        await ensureFfmpegBinaryFixture();

        spawnMock.mockImplementation(() => {
            const child = createMockChildProcess();
            queueMicrotask(() => {
                child.stderr.emit('data', Buffer.from('unsupported container'));
                child.emit('close', 1);
            });
            return child;
        });

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        try {
            await voiceInferenceRuntimeEngine.decodeAudioInput?.(input);
            throw new Error('expected_decodeAudioInput_to_throw');
        } catch (error) {
            expect(error).toMatchObject({ code: 'unsupported_codec' });
            // Decoder stderr can include file paths and other local details; do not leak it via error messages.
            if (error instanceof Error) {
                expect(error.message).not.toContain('unsupported container');
            }
        }
    });

    it('redacts spawn failures from packaged decoder errors', async () => {
        const rootDir = await createTempDir();
        const input = await createInputFixture(rootDir);
        await ensureFfmpegBinaryFixture();

        spawnMock.mockImplementation(() => {
            const child = createMockChildProcess();
            queueMicrotask(() => {
                child.emit('error', new Error('spawn /Users/leeroy/private/input.webm failed'));
            });
            return child;
        });

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        try {
            await voiceInferenceRuntimeEngine.decodeAudioInput?.(input);
            throw new Error('expected_decodeAudioInput_to_throw');
        } catch (error) {
            expect(error).toMatchObject({ code: 'runtime_unavailable' });
            if (error instanceof Error) {
                expect(error.message).toBe('voice_inference_runtime_unavailable');
                expect(error.message).not.toContain('/Users/leeroy/private');
            }
        }
    });

    it('loads constructors from the actual CommonJS ESM namespace default export', async () => {
        const rootDir = await createTempDir();
        const packId = 'kokoro-82m-v1.0-onnx-q8-wasm';
        const manifest = {
            packId,
            kind: 'tts_sherpa' as const,
            model: 'kokoro',
            version: '2026-04-17',
            files: manifestFiles([
                ...ZIPFORMER_SUPPORT_PATHS,
                'model.onnx',
                'voices.bin',
                'tokens.txt',
                'espeak-ng-data/en_dict',
            ]),
        };
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            mkdir(join(rootDir, 'espeak-ng-data')),
            writeFile(join(rootDir, 'model.onnx'), 'tts-model', 'utf8'),
            writeFile(join(rootDir, 'voices.bin'), 'tts-voices', 'utf8'),
            writeFile(join(rootDir, 'tokens.txt'), 'shared-tokens', 'utf8'),
            writeFile(join(rootDir, 'espeak-ng-data/en_dict'), 'dictionary', 'utf8'),
            ...ZIPFORMER_SUPPORT_PATHS.map((path) => writeFile(join(rootDir, path), 'support', 'utf8')),
        ]);

        const constructedConfigs: Record<string, unknown>[] = [];
        class MockOfflineTts {
            constructor(config: Record<string, unknown>) {
                constructedConfigs.push(config);
            }

            generate() {
                return {
                    samples: new Float32Array([0.1, 0.2]),
                    sampleRate: 16_000,
                };
            }
        }
        vi.doMock('sherpa-onnx-node', () => ({
            // `sherpa-onnx-node@1.12.38` is CommonJS. Node's ESM namespace exposes
            // OnlineRecognizer as a synthetic named export, while OfflineTts and
            // OfflineRecognizer are available only through `default`.
            OnlineRecognizer: class MockOnlineRecognizer {},
            default: {
                OnlineRecognizer: class MockDefaultOnlineRecognizer {},
                OfflineRecognizer: class MockOfflineRecognizer {},
                OfflineTts: MockOfflineTts,
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        await voiceInferenceRuntimeEngine.warmModel?.({
            packId,
            packDir: rootDir,
            manifest,
        });

        expect(constructedConfigs).toEqual([
            expect.objectContaining({
                model: expect.objectContaining({
                    kokoro: expect.objectContaining({
                        lang: 'en',
                    }),
                }),
            }),
        ]);
    });

    it.each([
        { hostCpus: 2, override: undefined, expected: 2 },
        { hostCpus: 11, override: undefined, expected: 5 },
        { hostCpus: 64, override: undefined, expected: 8 },
        { hostCpus: 64, override: '3', expected: 3 },
        { hostCpus: 11, override: 'invalid', expected: 5 },
    ])('configures Kokoro CPU threads ($hostCpus CPUs, override $override)', async ({ hostCpus, override, expected }) => {
        const input = await createKokoroFixture();
        vi.doMock('node:os', async (importOriginal) => ({
            ...await importOriginal<typeof import('node:os')>(),
            availableParallelism: () => hostCpus,
        }));
        vi.stubEnv('HAPPIER_VOICE_INFERENCE_KOKORO_NUM_THREADS', override);
        const construct = vi.fn();
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                constructor(config: unknown) { construct(config); }
            },
        }));
        try {
            const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
            await voiceInferenceRuntimeEngine.warmModel?.(input);
            expect(construct).toHaveBeenCalledWith(expect.objectContaining({
                model: expect.objectContaining({ numThreads: expected, provider: 'cpu' }),
            }));
        } finally {
            vi.doUnmock('node:os');
        }
    });

    it('uses the declared Kokoro frontend and speaker for synthesis and priming', async () => {
        const input = await createKokoroFixture();
        const manifest = {
            ...input.manifest,
            frontend: { lang: 'en-us', lexicon: 'espeak-ng-data/lexicon.txt' },
            voices: [{ id: 'first', title: 'First', sid: 2 }, { id: 'second', title: 'Second', sid: 7 }],
            defaultVoiceId: 'second',
        };
        const generatedSids: number[] = [];
        const constructedConfigs: Record<string, unknown>[] = [];
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                numSpeakers = 8;
                constructor(config: Record<string, unknown>) {
                    constructedConfigs.push(config);
                }
                generate({ sid }: Readonly<{ sid: number }>) {
                    generatedSids.push(sid);
                    return { samples: new Float32Array([sid / 10]), sampleRate: 16_000 };
                }
            },
        }));
        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const audio = await voiceInferenceRuntimeEngine.synthesizeTts({ ...input, manifest, voiceId: 'second' });
        await voiceInferenceRuntimeEngine.primeModel?.({ packId: input.packId, packDir: input.packDir, manifest });
        await voiceInferenceRuntimeEngine.synthesizeTts({ ...input, manifest, voiceId: 'first' });
        expect(Buffer.from(audio.bytes).subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(generatedSids).toEqual([7, 7, 2]);
        expect(constructedConfigs).toEqual([expect.objectContaining({
            model: expect.objectContaining({ kokoro: expect.objectContaining({
                lang: 'en-us', lexicon: join(input.packDir, 'espeak-ng-data/lexicon.txt'),
            }) }),
        })]);
    });

    it.each(['missing', 'directory'] as const)('rejects a %s declared Kokoro lexicon before loading native inference', async (kind) => {
        const input = await createKokoroFixture();
        const lexiconPath = join(input.packDir, 'espeak-ng-data/lexicon.txt');
        await rm(lexiconPath);
        if (kind === 'directory') await mkdir(lexiconPath);
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                constructor() { throw new Error('native_constructor_must_not_run'); }
            },
        }));
        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        await expect(voiceInferenceRuntimeEngine.synthesizeTts({
            ...input, manifest: { ...input.manifest, frontend: { lang: 'en-us', lexicon: 'espeak-ng-data/lexicon.txt' } },
        })).rejects.toMatchObject({ code: 'voice_inference_missing_tts_lexicon' });
    });

    it('speaks with the default Kokoro voice when the loaded model does not have the stored one', async () => {
        const input = await createKokoroFixture();
        const generatedSids: number[] = [];
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                numSpeakers = 3;
                generate({ sid }: Readonly<{ sid: number }>) {
                    generatedSids.push(sid);
                    return { samples: new Float32Array([0.1]), sampleRate: 16_000 };
                }
            },
        }));
        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        await voiceInferenceRuntimeEngine.synthesizeTts({ ...input, voiceId: 'unknown-voice' });
        await voiceInferenceRuntimeEngine.synthesizeTts({ ...input, voiceId: 'sid:2' });
        await voiceInferenceRuntimeEngine.synthesizeTts({ ...input, voiceId: 'sid:3' });
        expect(generatedSids).toEqual([0, 2, 0]);
    });

    it('does not cache a Kokoro runtime when native construction finishes after cancellation', async () => {
        const rootDir = await createTempDir();
        const packId = 'kokoro-82m-v1.0-onnx-q8-wasm';
        const manifest = {
            packId,
            kind: 'tts_sherpa' as const,
            model: 'kokoro',
            version: '2026-04-17',
            files: manifestFiles([
                ...ZIPFORMER_SUPPORT_PATHS,
                'model.onnx',
                'voices.bin',
                'tokens.txt',
                'espeak-ng-data/en_dict',
            ]),
        };
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            mkdir(join(rootDir, 'espeak-ng-data')),
            writeFile(join(rootDir, 'model.onnx'), 'tts-model', 'utf8'),
            writeFile(join(rootDir, 'voices.bin'), 'tts-voices', 'utf8'),
            writeFile(join(rootDir, 'tokens.txt'), 'shared-tokens', 'utf8'),
            writeFile(join(rootDir, 'espeak-ng-data/en_dict'), 'dictionary', 'utf8'),
            ...ZIPFORMER_SUPPORT_PATHS.map((path) => writeFile(join(rootDir, path), 'support', 'utf8')),
        ]);

        const abortController = new AbortController();
        let constructed = 0;
        let disposed = 0;
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                constructor() {
                    constructed += 1;
                    // Native construction has no precise abort API. The current attempt ends
                    // while the exact constructor owns initialization.
                    abortController.abort();
                }

                dispose() {
                    disposed += 1;
                }

                generate() {
                    return {
                        samples: new Float32Array([0.1, 0.2]),
                        sampleRate: 16_000,
                    };
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const warmModel = voiceInferenceRuntimeEngine.warmModel;
        if (!warmModel) {
            throw new Error('expected_warm_model');
        }

        await expect(warmModel({
            packId,
            packDir: rootDir,
            manifest,
            signal: abortController.signal,
        })).rejects.toMatchObject({ code: 'cancelled' });
        expect(constructed).toBe(1);
        expect(disposed).toBe(1);

        await warmModel({
            packId,
            packDir: rootDir,
            manifest,
        });
        expect(constructed).toBe(2);
    });

    it('disposes warmed cached runtimes when releaseModel is invoked', async () => {
        const rootDir = await createTempDir();
        const ttsManifest = {
            packId: 'kokoro-82m-v1.0-onnx-q8-wasm',
            kind: 'tts_sherpa' as const,
            model: 'kokoro',
            version: '2026-04-17',
            files: manifestFiles([
                ...ZIPFORMER_SUPPORT_PATHS,
                'model.onnx',
                'voices.bin',
                'tokens.txt',
                'espeak-ng-data/en_dict',
            ]),
        };
        const sttManifest = {
            packId: ZIPFORMER_PACK_ID,
            kind: 'stt_sherpa' as const,
            model: 'sherpa',
            version: '2026-04-17',
            files: manifestFiles([...ZIPFORMER_SUPPORT_PATHS, 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt']),
        };
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            mkdir(join(rootDir, 'espeak-ng-data')),
            writeFile(join(rootDir, 'model.onnx'), 'tts-model', 'utf8'),
            writeFile(join(rootDir, 'voices.bin'), 'tts-voices', 'utf8'),
            writeFile(join(rootDir, 'tokens.txt'), 'shared-tokens', 'utf8'),
            writeFile(join(rootDir, 'encoder.onnx'), 'stt-encoder', 'utf8'),
            writeFile(join(rootDir, 'decoder.onnx'), 'stt-decoder', 'utf8'),
            writeFile(join(rootDir, 'joiner.onnx'), 'stt-joiner', 'utf8'),
            ...ZIPFORMER_SUPPORT_PATHS.map((path) => writeFile(join(rootDir, path), 'support', 'utf8')),
        ]);

        const disposedKinds: string[] = [];
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                generate() {
                    return {
                        samples: new Float32Array([0.1, 0.2]),
                        sampleRate: 16_000,
                    };
                }

                dispose() {
                    disposedKinds.push('tts');
                }
            },
            OnlineRecognizer: class MockOnlineRecognizer {
                createStream() {
                    return {
                        acceptWaveform() {},
                        inputFinished() {},
                    };
                }

                isReady() {
                    return false;
                }

                decode() {}

                getResult() {
                    return { text: 'decoded' };
                }

                close() {
                    disposedKinds.push('stt');
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        await voiceInferenceRuntimeEngine.warmModel?.({
            packId: ttsManifest.packId,
            packDir: rootDir,
            manifest: ttsManifest,
        });
        await voiceInferenceRuntimeEngine.warmModel?.({
            packId: sttManifest.packId,
            packDir: rootDir,
            manifest: sttManifest,
        });

        await voiceInferenceRuntimeEngine.releaseModel?.({
            packId: ttsManifest.packId,
            packDir: rootDir,
            manifest: ttsManifest,
        });
        await voiceInferenceRuntimeEngine.releaseModel?.({
            packId: sttManifest.packId,
            packDir: rootDir,
            manifest: sttManifest,
        });

        expect(disposedKinds).toEqual(['tts', 'stt']);
    });

    it('creates true streaming STT sessions with partial, endpoint, and final events', async () => {
        vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
        const { logger } = await import('@/ui/logger');
        const log = vi.spyOn(logger, 'debugLocalFile');
        const rootDir = await createTempDir();
        const sttManifest = {
            packId: 'vp-public-zipformer',
            kind: 'stt_sherpa' as const,
            model: 'sherpa',
            version: '2026-04-17',
            files: manifestFiles([...ZIPFORMER_SUPPORT_PATHS, 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt']),
        };
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            writeFile(join(rootDir, 'tokens.txt'), 'shared-tokens', 'utf8'),
            writeFile(join(rootDir, 'encoder.onnx'), 'stt-encoder', 'utf8'),
            writeFile(join(rootDir, 'decoder.onnx'), 'stt-decoder', 'utf8'),
            writeFile(join(rootDir, 'joiner.onnx'), 'stt-joiner', 'utf8'),
            ...ZIPFORMER_SUPPORT_PATHS.map((path) => writeFile(join(rootDir, path), 'support', 'utf8')),
        ]);

        const acceptedSamples: number[] = [];
        const decoded: string[] = [];
        const resetCalls: string[] = [];
        let tailPending = false;
        let inputFinished = false;
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {
                generate() {
                    return {
                        samples: new Float32Array([0.1, 0.2]),
                        sampleRate: 16_000,
                    };
                }
            },
            OnlineRecognizer: class MockOnlineRecognizer {
                private decodeCount = 0;

                createStream() {
                    return {
                        acceptWaveform: ({ samples }: { samples: Float32Array }) => {
                            acceptedSamples.push(samples.length);
                            if (samples.length === 10560 && samples.every((sample) => sample === 0)) {
                                expect(inputFinished).toBe(false);
                                tailPending = true;
                            }
                        },
                        inputFinished: () => {
                            inputFinished = true;
                            decoded.push('inputFinished');
                        },
                    };
                }

                isReady() {
                    return this.decodeCount < 1 || (inputFinished && tailPending);
                }

                decode() {
                    this.decodeCount += 1;
                    tailPending = false;
                    decoded.push(`decode:${this.decodeCount}`);
                }

                getResult() {
                    return this.decodeCount === 1 ? { text: 'hel' } : { text: 'hello' };
                }

                isEndpoint() {
                    return this.decodeCount === 1;
                }

                reset() {
                    resetCalls.push('reset');
                    this.decodeCount = 2;
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const session = await voiceInferenceRuntimeEngine.createStreamingTranscriptionSession?.({
            requestId: 'stt-stream-runtime',
            packId: PUBLIC_ZIPFORMER_PACK_ID,
            packDir: rootDir,
            manifest: sttManifest,
            runtimeDescriptor: {
                family: 'sherpa_zipformer_streaming',
                artifacts: {
                    encoder: { type: 'file', path: 'encoder.onnx' },
                    decoder: { type: 'file', path: 'decoder.onnx' },
                    joiner: { type: 'file', path: 'joiner.onnx' },
                    tokens: { type: 'file', path: 'tokens.txt' },
                },
                abiVersion: 1,
                minHostVersion: '0.2.10',
                platforms: ['darwin', 'linux', 'win32'],
                architectures: ['arm64', 'x64'],
            },
            supportArtifacts: [
                { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
                { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
                { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
                { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
            ],
            language: 'en',
            format: {
                sampleRateHz: 16_000,
                channelCount: 1,
                bitsPerSample: 16,
                ffmpegCodec: 'pcm_s16le',
            },
        });

        await expect(session?.appendPcm16({ seq: 0, pcm16Bytes: new Uint8Array([0, 0, 1, 0]) })).resolves.toEqual({
            events: [
                { type: 'partial', seq: 0, text: 'hel', isEndpoint: true, confidence: null },
                { type: 'endpoint', seq: 0, transcript: 'hel', reason: 'vad', endpointDecision: {
                    endpointRule: 'unreported_by_recognizer', monotonicMs: expect.any(Number), timeOriginMs: performance.timeOrigin,
                } },
            ],
        });
        await expect(session?.finish({ finalSeq: 0 })).resolves.toEqual({
            text: 'hel hello',
            language: 'en',
            events: [
                { type: 'partial', seq: 0, text: 'hello', isEndpoint: false, confidence: null },
                { type: 'final', seq: 0, text: 'hel hello', language: 'en', modelPackId: PUBLIC_ZIPFORMER_PACK_ID },
            ],
        });
        expect(acceptedSamples).toEqual([2, 10560]);
        expect(decoded).toEqual(['decode:1', 'inputFinished', 'decode:3']);
        expect(resetCalls).toEqual(['reset']);
        expect(log.mock.calls.filter(([message]) => message === '[Voice] Latency phase')).toEqual([
            ['[Voice] Latency phase', expect.objectContaining({
                phase: 'endpoint_decided', requestId: 'stt-stream-runtime', sequence: 0,
                endpointRule: 'unreported_by_recognizer', monotonicMs: expect.any(Number),
            })],
        ]);
    });

    it('flushes the complete Zipformer file-decoding tail before committing the transcript', async () => {
        const rootDir = await createTempDir();
        const filePath = join(rootDir, 'tail.wav');
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            writeFile(filePath, createMonoPcm16WavBuffer(32)),
            ...['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', ...ZIPFORMER_SUPPORT_PATHS]
                .map((path) => writeFile(join(rootDir, path), 'fixture')),
        ]);
        const input = await createInputFixture(rootDir, {
            filePath,
            inputMimeType: 'audio/wav',
            manifest: {
                packId: ZIPFORMER_PACK_ID,
                kind: 'stt_sherpa',
                model: 'sherpa',
                version: '2026-04-17',
                files: manifestFiles(['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', ...ZIPFORMER_SUPPORT_PATHS]),
            },
        });

        let tailAccepted = false;
        let finished = false;
        let decoded = false;
        vi.doMock('sherpa-onnx-node', () => ({
            OnlineRecognizer: class {
                createStream() {
                    return {
                        acceptWaveform({ samples, sampleRate }: { samples: Float32Array; sampleRate: number }) {
                            // External sherpa-onnx v1.12.38 file-decoding recipe: 660 ms at 16 kHz.
                            // The previous 400 ms tail reproduced WINDOW → WI on retained live audio.
                            if (samples.length === 10560 && samples.every((sample) => sample === 0)) {
                                expect(finished).toBe(false);
                                expect(sampleRate).toBe(16000);
                                tailAccepted = true;
                            }
                        },
                        inputFinished() { finished = true; },
                    };
                }
                isReady() { return tailAccepted && finished && !decoded; }
                decode() { decoded = true; }
                getResult() { return { text: decoded ? 'tail flushed' : 'unfinished' }; }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        await expect(voiceInferenceRuntimeEngine.transcribeAudio(input)).resolves.toEqual({
            text: 'tail flushed', language: 'en',
        });
    });

    it('observes timer-driven cancellation before an online Zipformer append drains all ready decode work', async () => {
        const rootDir = await createTempDir();
        const sttManifest = {
            packId: 'vp-public-zipformer-cancellation',
            kind: 'stt_sherpa' as const,
            model: 'sherpa',
            version: '2026-04-17',
            files: manifestFiles([...ZIPFORMER_SUPPORT_PATHS, 'encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt']),
        };
        await mkdir(join(rootDir, 'LICENSES'));
        await Promise.all([
            writeFile(join(rootDir, 'tokens.txt'), 'shared-tokens', 'utf8'),
            writeFile(join(rootDir, 'encoder.onnx'), 'stt-encoder', 'utf8'),
            writeFile(join(rootDir, 'decoder.onnx'), 'stt-decoder', 'utf8'),
            writeFile(join(rootDir, 'joiner.onnx'), 'stt-joiner', 'utf8'),
            ...ZIPFORMER_SUPPORT_PATHS.map((path) => writeFile(join(rootDir, path), 'support', 'utf8')),
        ]);

        const abortController = new AbortController();
        const totalDecodeIterations = 64;
        let decodeCount = 0;
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OnlineRecognizer: class MockOnlineRecognizer {
                createStream() {
                    return {
                        acceptWaveform() {},
                        inputFinished() {},
                    };
                }

                isReady() {
                    return decodeCount < totalDecodeIterations;
                }

                decode() {
                    decodeCount += 1;
                    if (decodeCount === 1) {
                        setImmediate(() => abortController.abort());
                    }
                }

                getResult() {
                    return { text: 'must not escape' };
                }

                isEndpoint() {
                    return false;
                }

                reset() {}
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const session = await voiceInferenceRuntimeEngine.createStreamingTranscriptionSession?.({
            requestId: 'stt-stream-cancel-during-decode',
            packId: PUBLIC_ZIPFORMER_PACK_ID,
            packDir: rootDir,
            manifest: sttManifest,
            runtimeDescriptor: {
                family: 'sherpa_zipformer_streaming',
                artifacts: {
                    encoder: { type: 'file', path: 'encoder.onnx' },
                    decoder: { type: 'file', path: 'decoder.onnx' },
                    joiner: { type: 'file', path: 'joiner.onnx' },
                    tokens: { type: 'file', path: 'tokens.txt' },
                },
                abiVersion: 1,
                minHostVersion: '0.2.10',
                platforms: ['darwin', 'linux', 'win32'],
                architectures: ['arm64', 'x64'],
            },
            supportArtifacts: [
                { type: 'file', kind: 'license', path: 'LICENSES/Apache-2.0.txt' },
                { type: 'file', kind: 'license', path: 'LICENSES/GPL-3.0.txt' },
                { type: 'file', kind: 'provenance', path: 'LICENSES/README.txt' },
                { type: 'file', kind: 'notice', path: 'THIRD_PARTY_NOTICES.txt' },
            ],
            language: 'en',
            format: {
                sampleRateHz: 16_000,
                channelCount: 1,
                bitsPerSample: 16,
                ffmpegCodec: 'pcm_s16le',
            },
        });

        await expect(session?.appendPcm16({
            seq: 0,
            pcm16Bytes: new Uint8Array([0, 0]),
            signal: abortController.signal,
        })).rejects.toMatchObject({ code: 'cancelled' });
        expect(decodeCount).toBeGreaterThan(0);
        expect(decodeCount).toBeLessThan(totalDecodeIterations);
    });

    it('loads Parakeet through the offline NeMo transducer ABI and transcribes canonical wav input', async () => {
        const rootDir = await createTempDir();
        const input = await createParakeetFixture(rootDir);
        const configs: Record<string, unknown>[] = [];
        const accepted: Array<{ sampleRate: number; sampleCount: number }> = [];

        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OnlineRecognizer: class UnexpectedOnlineRecognizer {
                constructor() {
                    throw new Error('parakeet_must_not_use_online_recognizer');
                }
            },
            OfflineRecognizer: class MockOfflineRecognizer {
                constructor(config: Record<string, unknown>) {
                    configs.push(config);
                }

                createStream() {
                    return {
                        acceptWaveform: ({ samples, sampleRate }: { samples: Float32Array; sampleRate: number }) => {
                            accepted.push({ sampleRate, sampleCount: samples.length });
                        },
                    };
                }

                async decodeAsync() {
                    return { text: 'Hello from Parakeet.' };
                }

                getResult() {
                    throw new Error('decodeAsync_result_should_be_canonical');
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        await expect(voiceInferenceRuntimeEngine.transcribeAudio(input)).resolves.toEqual({
            text: 'Hello from Parakeet.',
            language: 'en',
        });
        expect(configs).toEqual([{
            featConfig: {
                sampleRate: 16_000,
                featureDim: 80,
            },
            modelConfig: {
                transducer: {
                    encoder: join(rootDir, 'encoder.int8.onnx'),
                    decoder: join(rootDir, 'decoder.int8.onnx'),
                    joiner: join(rootDir, 'joiner.int8.onnx'),
                },
                tokens: join(rootDir, 'tokens.txt'),
                numThreads: 2,
                provider: 'cpu',
                modelType: 'nemo_transducer',
            },
        }]);
        expect(accepted).toEqual([{ sampleRate: 16_000, sampleCount: 32 }]);
    });

    it.each([
        { name: 'recovers an empty whole decode after a three second pause', parts: [8000, -8000], gap: 3, whole: '', timestamps: [], text: 'Ouvre les paramètres. Du projet.', decodes: 3 },
        { name: 'recovers the last word after eight seconds', parts: [8000, -8000], gap: 8, whole: 'Send it to', timestamps: [0.16, 0.32, 0.48], text: 'Send it to Willow.', decodes: 2 },
        { name: 'places recovered speech between the original words', parts: [8000, -8000, 4000], gap: 1, whole: 'Send it to tomorrow.', timestamps: [0.16, 0.32, 0.48, 4.16], text: 'Send it to Willow. tomorrow.', decodes: 2 },
        { name: 'leaves a separated noise burst out of the transcript', parts: [8000, 6000], gap: 1, whole: 'Send it to.', timestamps: [0.16, 0.32, 0.48], text: 'Send it to.', decodes: 1 },
        { name: 'keeps a quiet speaker in the whole decode', parts: [128], gap: 0, whole: 'Whisper.', timestamps: [0.16], text: 'Whisper.', decodes: 1 },
    ])('$name', async ({ parts, gap, whole, timestamps, text, decodes }) => {
        const sampleRate = 16_000;
        const input = await createParakeetFixture(await createTempDir());
        const pcm = Buffer.concat([
            createMonoPcm16WavBuffer(0, sampleRate),
            Buffer.alloc((parts.length + (parts.length - 1) * gap) * sampleRate * 2),
        ]);
        pcm.writeUInt32LE(pcm.length - 8, 4);
        pcm.writeUInt32LE(pcm.length - 44, 40);
        let noise = 17;
        for (const [part, amplitude] of parts.entries()) {
            const start = part * (1 + gap) * sampleRate;
            for (let index = start; index < start + sampleRate; index += 1) {
                // Keep the span identity on its first sample. The remaining
                // waveform has a voiced pitch, or a deterministic noise burst.
                const offset = index - start;
                noise = (Math.imul(noise, 1_664_525) + 1_013_904_223) >>> 0;
                const wave = amplitude === 6000 ? noise / 2_147_483_648 - 1 : Math.cos(2 * Math.PI * offset / 96);
                const magnitude = Math.abs(amplitude) - 2;
                pcm.writeInt16LE(offset === 0 ? amplitude : Math.round(magnitude * wave), 44 + 2 * index);
            }
        }
        await writeFile(input.filePath, pcm);
        let decodeCount = 0;

        class OfflineStream {
            samples = new Float32Array(0);
            acceptWaveform({ samples }: { samples: Float32Array }) {
                this.samples = new Float32Array(samples);
            }
        }
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OfflineRecognizer: class MockOfflineRecognizer {
                createStream() {
                    return new OfflineStream();
                }

                async decodeAsync({ samples }: OfflineStream) {
                    decodeCount += 1;
                    if (samples.length === (pcm.length - 44) / 2) {
                        return { text: whole, timestamps, tokens: whole.match(/\s*\S+/g) ?? [] };
                    }
                    if (samples.includes(8000 / 32768)) return { text: 'Ouvre les paramètres.' };
                    if (samples.includes(-8000 / 32768)) return { text: whole ? 'Willow.' : 'Du projet.' };
                    return { text: 'Yeah.' };
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        await expect(voiceInferenceRuntimeEngine.transcribeAudio(input)).resolves.toEqual({ text, language: 'en' });
        expect(decodeCount).toBe(decodes);
    });

    it('drops an offline Parakeet result when cancellation wins during native decode', async () => {
        const rootDir = await createTempDir();
        const abortController = new AbortController();
        const input = await createParakeetFixture(rootDir);
        let resolveDecode: (value: { text: string }) => void = () => {
            throw new Error('decode_gate_not_initialized');
        };
        const decodePromise = new Promise<{ text: string }>((resolve) => {
            resolveDecode = resolve;
        });
        const decodeStarted = new Promise<void>((resolve) => {
            vi.doMock('sherpa-onnx-node', () => ({
                OfflineTts: class MockOfflineTts {},
                OnlineRecognizer: class UnexpectedOnlineRecognizer {},
                OfflineRecognizer: class MockOfflineRecognizer {
                    createStream() {
                        return { acceptWaveform() {} };
                    }

                    decodeAsync() {
                        resolve();
                        return decodePromise;
                    }
                },
            }));
        });

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const pending = voiceInferenceRuntimeEngine.transcribeAudio({ ...input, signal: abortController.signal });
        await decodeStarted;
        abortController.abort();
        resolveDecode({ text: 'must not escape' });

        await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    });

    it('warms, primes, reuses, and unloads a Parakeet offline runtime deterministically', async () => {
        const rootDir = await createTempDir();
        const input = await createParakeetFixture(rootDir);
        let constructed = 0;
        let decoded = 0;
        let closed = 0;
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OnlineRecognizer: class UnexpectedOnlineRecognizer {},
            OfflineRecognizer: class MockOfflineRecognizer {
                constructor() {
                    constructed += 1;
                }

                createStream() {
                    return { acceptWaveform() {} };
                }

                async decodeAsync() {
                    decoded += 1;
                    return { text: '' };
                }

                getResult() {
                    return { text: '' };
                }

                close() {
                    closed += 1;
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');
        const modelInput = {
            packId: input.packId,
            packDir: input.packDir,
            manifest: input.manifest,
        };
        await voiceInferenceRuntimeEngine.warmModel?.(modelInput);
        await voiceInferenceRuntimeEngine.warmModel?.(modelInput);
        await voiceInferenceRuntimeEngine.primeModel?.(modelInput);
        await voiceInferenceRuntimeEngine.releaseModel?.(modelInput);
        await voiceInferenceRuntimeEngine.warmModel?.(modelInput);

        expect({ constructed, decoded, closed }).toEqual({ constructed: 2, decoded: 1, closed: 1 });
    });

    it('keeps Parakeet unavailable to the true-streaming STT operation', async () => {
        const rootDir = await createTempDir();
        const input = await createParakeetFixture(rootDir);
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OnlineRecognizer: class UnexpectedOnlineRecognizer {},
            OfflineRecognizer: class MockOfflineRecognizer {
                createStream() {
                    return { acceptWaveform() {} };
                }

                decode() {}

                getResult() {
                    return { text: '' };
                }
            },
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        await expect(voiceInferenceRuntimeEngine.createStreamingTranscriptionSession?.({
            requestId: 'parakeet-stream-rejected',
            packId: input.packId,
            packDir: input.packDir,
            manifest: input.manifest,
            language: 'en',
            format: {
                sampleRateHz: 16_000,
                channelCount: 1,
                bitsPerSample: 16,
                ffmpegCodec: 'pcm_s16le',
            },
        })).rejects.toMatchObject({
            code: 'runtime_unavailable',
            message: 'voice_inference_streaming_stt_unavailable',
        });
    });

    it('fails Parakeet loading with a typed error when a manifest-declared role is absent', async () => {
        const rootDir = await createTempDir();
        const input = await createParakeetFixture(rootDir, { omitEncoder: true });
        vi.doMock('sherpa-onnx-node', () => ({
            OfflineTts: class MockOfflineTts {},
            OnlineRecognizer: class MockOnlineRecognizer {},
            OfflineRecognizer: class MockOfflineRecognizer {},
        }));

        const { voiceInferenceRuntimeEngine } = await import('./packagedVoiceInferenceRuntime');

        await expect(voiceInferenceRuntimeEngine.transcribeAudio(input)).rejects.toMatchObject({
            code: 'voice_inference_missing_stt_encoder',
        });
    });
});
