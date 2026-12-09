import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { sourcePluginUiBuildOptions } from '../../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { evaluatePortableCommonJs } from '../../../../../plugin-sdk/src/test-support/evaluatePortableCommonJs.js';
import { buildUniversalPluginUiArtifacts } from '../../../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import type { RealtimeVoiceProviderRuntime, VoiceConnectionMediaHost } from '@happier-dev/plugin-sdk/voice/client';
import type { activate } from './runtime.js';

const networkFetch = globalThis.fetch;
let scratch: string;
let artifactSource: string;

beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'happier-openai-artifact-'));
    const manifestPath = join(scratch, 'plugin.json');
    await writeFile(manifestPath, JSON.stringify(PLUGIN_MANIFEST));
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const repoRoot = fileURLToPath(new URL('../../../../../../', import.meta.url));
    const options = await sourcePluginUiBuildOptions({ repoRoot });
    const artifact = await buildUniversalPluginUiArtifacts(projectRoot, manifestPath, {
        ...options,
        outputDir: join(scratch, 'artifacts'),
    });
    const voice = artifact.manifest.entries.find((entry) => entry.artifactId === 'voice-runtime-web');
    if (!voice) throw new Error('Missing OpenAI realtime artifact');
    artifactSource = await readFile(join(artifact.artifactsRoot, voice.entry), 'utf8');
}, 60_000);

afterAll(async () => {
    if (scratch) await rm(scratch, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllGlobals());

async function loadSignaling(os: 'web' | 'ios' | 'android', nativeFetch: typeof fetch) {
    const module: { exports: { activate?: typeof activate } } = { exports: {} };
    const loadNativeFetch = vi.fn(() => ({ fetch: nativeFetch }));
    evaluatePortableCommonJs(artifactSource, module, (specifier) => {
        if (specifier === 'react-native') return { Platform: { OS: os } };
        if (specifier === 'expo/fetch') return loadNativeFetch();
        throw new Error(`Unexpected host import: ${specifier}`);
    });
    if (!module.exports.activate) throw new Error('Missing OpenAI artifact activation export');
    const register = vi.fn<Parameters<typeof activate>[0]['voiceProviders']['register']>();
    module.exports.activate({ voiceProviders: { register } });
    const leaf = register.mock.calls[0]?.[1];
    if (leaf?.kind !== 'conversation') throw new Error('OpenAI artifact did not register its realtime runtime');
    const signal = new AbortController().signal;
    const prepared = await leaf.protocol.prepare({
        controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, platform: os, signal,
        providerConfig: { model: { kind: 'pinned', id: 'gpt-realtime' }, voice: 'marin', instructions: null,
            turnDetection: 'server_vad', inputTranscriptionModel: null },
        credentials: { phase: 'prepare', raw: null, mediated: { request: async () => ({
            status: 200,
            finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ value: 'test-token', expires_at: Math.floor(Date.now() / 1_000) + 60,
                session: { type: 'realtime', object: 'realtime.session', id: 'session', model: 'gpt-realtime' } })),
        }) } },
    });
    if (prepared.kind !== 'prepared') throw new Error(`OpenAI artifact could not prepare signaling: ${prepared.kind}`);
    const createWebRtcConnection = vi.fn<VoiceConnectionMediaHost['createWebRtcConnection']>();
    await leaf.createConnection({
        session: prepared.session, attemptId: 1, signal, tools: [],
        execution: { kind: 'direct_media' }, credentials: { phase: 'connection', raw: null, mediated: null },
        mic: { getStream: () => null }, interruption: { duckGain: 0.18, retainedOutputMaxMs: 1_500 },
        levels: { onOutputLevel: vi.fn() },
        media: { createWebRtcConnection, createPcmConnection: vi.fn(), createSdkHandleConnection: vi.fn() },
        // The signaling fixture provides media and HTTP. UI capabilities are outside this boundary.
        ui: {} as Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['ui'],
    });
    const signaling = createWebRtcConnection.mock.calls[0]?.[0].signaling;
    if (!signaling) throw new Error('OpenAI artifact did not start signaling through the media host');
    return { signaling, loadNativeFetch };
}

async function withHttpPeer(respond: RequestListener, test: (url: string) => Promise<void>) {
    const server = createServer(respond);
    server.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
        await test(`http://127.0.0.1:${address.port}/offer`);
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeAllConnections();
        });
    }
}

describe('OpenAI realtime artifact host fetch', () => {
    it('uses browser fetch without loading Expo on web', async () => {
        const browserFetch = vi.fn(async () => new Response('answer-sdp'));
        vi.stubGlobal('fetch', browserFetch);
        const { signaling, loadNativeFetch } = await loadSignaling('web', networkFetch);
        expect(loadNativeFetch).not.toHaveBeenCalled();
        const signal = new AbortController().signal;
        await expect(signaling.exchangeOffer({ offerSdp: 'offer', signal })).resolves.toEqual({ answerSdp: 'answer-sdp' });
        expect(browserFetch).toHaveBeenCalledWith(
            'https://api.openai.com/v1/realtime/calls',
            expect.objectContaining({ redirect: 'error', signal }),
        );
        expect(loadNativeFetch).not.toHaveBeenCalled();
    });

    it.each(['ios', 'android'] as const)('cancels a %s response after the body starts', async (os) => {
        let signalBodyStarted!: () => void;
        const bodyStarted = new Promise<void>((resolve) => { signalBodyStarted = resolve; });
        const browserFetch = vi.fn();
        vi.stubGlobal('fetch', browserFetch);
        await withHttpPeer((_request, response) => {
            response.writeHead(200, { 'Content-Type': 'application/sdp' });
            response.write('partial-answer');
        }, async (callsUrl) => {
            const { signaling, loadNativeFetch } = await loadSignaling(os, async (_input, init) => {
                const response = await networkFetch(callsUrl, init);
                const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
                    transform(chunk, controller) {
                        controller.enqueue(chunk);
                        signalBodyStarted();
                    },
                }));
                return new Response(body, response);
            });
            expect(loadNativeFetch).not.toHaveBeenCalled();
            const controller = new AbortController();
            const result = signaling.exchangeOffer({ offerSdp: 'offer', signal: controller.signal });
            const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
            await Promise.race([bodyStarted, result]);
            controller.abort();
            await rejected;
            expect(loadNativeFetch).toHaveBeenCalledOnce();
        });
        expect(browserFetch).not.toHaveBeenCalled();
    });

    it.each(['ios', 'android'] as const)('rejects a %s redirect before reaching the target', async (os) => {
        const redirectTarget = vi.fn();
        const browserFetch = vi.fn();
        vi.stubGlobal('fetch', browserFetch);
        await withHttpPeer((request, response) => {
            if (request.url === '/offer') {
                response.writeHead(307, { Location: '/target' });
                response.end();
                return;
            }
            redirectTarget();
            response.end('redirected-answer');
        }, async (callsUrl) => {
            const { signaling, loadNativeFetch } = await loadSignaling(os, (_input, init) => networkFetch(callsUrl, init));
            await expect(signaling.exchangeOffer({
                offerSdp: 'offer',
                signal: new AbortController().signal,
            })).rejects.toBeInstanceOf(TypeError);
            expect(loadNativeFetch).toHaveBeenCalledOnce();
        });
        expect(redirectTarget).not.toHaveBeenCalled();
        expect(browserFetch).not.toHaveBeenCalled();
    });
});
