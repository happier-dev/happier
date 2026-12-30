import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RunnerArtifactAvailabilityProjectionV1Schema } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';

// Test-only minisign keys; the operator's real source key never enters a test.
function minisignSigner(keyIdByte: number) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const keyId = Buffer.alloc(8, keyIdByte);
    const publicKeyFile = `untrusted comment: minisign public key\n${Buffer.concat([
        Buffer.from('Ed'), keyId, publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
    ]).toString('base64')}\n`;
    return {
        publicKeyFile,
        sign(text: string) {
            const signature = sign(null, Buffer.from(text), privateKey);
            const comment = 'happier-runner 0.3.0 source';
            return ['untrusted comment: signature from minisign secret key',
                Buffer.concat([Buffer.from('Ed'), keyId, signature]).toString('base64'),
                `trusted comment: ${comment}`,
                sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey).toString('base64'), ''].join('\n');
        },
    };
}

const BASE_URL = 'https://home.example.test';
const ROUTE = '/v1/ephemeral-runners/source-publication/:name';
const archiveName = 'happier-runner-v0.3.0-linux-x64.zip';
const checksumsName = 'checksums-happier-runner-v0.3.0.txt';
const archiveBytes = Buffer.from('source-built runner archive bytes');
const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
const identity = { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256 } as const;
const operator = minisignSigner(5);
const stranger = minisignSigner(5);

type BuiltServer = Readonly<{
    availability: typeof import('./runnerArtifactAvailability');
    publication: typeof import('./sourceRunnerPublication');
}>;

let root: string;
let publicationDir: string;

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'happier-source-runner-'));
    publicationDir = join(root, 'dist', 'release-assets', 'runner');
    await mkdir(publicationDir, { recursive: true });
    const metadata = { sizeBytes: archiveBytes.byteLength, entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 21, mode: 0o755 }] };
    const checksumsText = `${sha256}  ${archiveName}\n# happier-artifact-v1 ${JSON.stringify({ name: archiveName, ...metadata })}\n`;
    await writeFile(join(publicationDir, archiveName), archiveBytes);
    await writeFile(join(publicationDir, checksumsName), checksumsText);
    // Signed offline by the operator; only the signature file reaches the Stack.
    await writeFile(join(publicationDir, `${checksumsName}.minisig`), operator.sign(checksumsText));
});

afterAll(async () => { await rm(root, { recursive: true, force: true }); });

/** Build the server modules the way a builder does: only `define` differs between builds. */
async function buildServer(name: string, define: Record<string, string>): Promise<BuiltServer> {
    const outdir = join(root, name);
    await build({
        entryPoints: {
            availability: fileURLToPath(new URL('./runnerArtifactAvailability.ts', import.meta.url)),
            publication: fileURLToPath(new URL('./sourceRunnerPublication.ts', import.meta.url)),
        },
        outdir, outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm',
        conditions: ['happier-source'], define,
    });
    return {
        availability: await import(/* @vite-ignore */ pathToFileURL(join(outdir, 'availability.mjs')).href),
        publication: await import(/* @vite-ignore */ pathToFileURL(join(outdir, 'publication.mjs')).href),
    };
}

function githubAbsent() {
    const requests: string[] = [];
    // Genuine HTTP boundary: the release reader stays real beneath it.
    const fetchImpl: typeof fetch = async (input) => { requests.push(String(input)); return new Response('', { status: 404 }); };
    return { fetchImpl, requests };
}

async function serve(server: BuiltServer, name: string) {
    const app = fastify();
    try {
        server.publication.registerSourceRunnerPublicationRoutes(app);
        return { registered: app.hasRoute({ method: 'GET', url: ROUTE }),
            response: await app.inject({ method: 'GET', url: `/v1/ephemeral-runners/source-publication/${encodeURIComponent(name)}` }) };
    } finally { await app.close(); }
}

describe('source Runner publication', () => {
    it('neither reads nor serves a source publication when the builder compiled in no source key', async () => {
        // The "builder forgot" case: the publication location alone switches nothing.
        const server = await buildServer('no-key', {
            __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: JSON.stringify(publicationDir),
        });
        const github = githubAbsent();
        const source = { fetchImpl: github.fetchImpl, sourcePublicationBaseUrl: BASE_URL };
        await expect(server.availability.readPublishedRunnerArtifacts(source)).resolves.toEqual([]);
        await expect(server.availability.resolveRunnerArtifactAvailability(identity, source))
            .resolves.toEqual({ ok: false, reason: 'not_published' });
        expect(github.requests.every((url) => url.startsWith('https://api.github.com/'))).toBe(true);
        const served = await serve(server, archiveName);
        expect(served.registered).toBe(false);
        expect(served.response.statusCode).toBe(404);
    });

    it('trusts, advertises and serves a publication signed by the compiled source key', async () => {
        const server = await buildServer('operator-key', {
            __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__: JSON.stringify(operator.publicKeyFile),
            __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: JSON.stringify(publicationDir),
        });
        const github = githubAbsent();
        const source = { fetchImpl: github.fetchImpl, sourcePublicationBaseUrl: BASE_URL };
        const routeBase = `${BASE_URL}/v1/ephemeral-runners/source-publication`;
        const artifacts = await server.availability.readPublishedRunnerArtifacts(source);
        expect(artifacts).toEqual([{
            identity, channel: 'stable', url: `${routeBase}/${archiveName}`,
            checksumsUrl: `${routeBase}/${checksumsName}`, checksumsSignatureUrl: `${routeBase}/${checksumsName}.minisig`,
            sizeBytes: archiveBytes.byteLength, entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 21, mode: 0o755 }],
        }]);
        expect(RunnerArtifactAvailabilityProjectionV1Schema.parse({ status: 'available', artifacts })).toBeTruthy();
        await expect(server.availability.resolveRunnerArtifactAvailability(identity, source))
            .resolves.toMatchObject({ ok: true, artifact: { identity } });
        await expect(server.availability.resolveRunnerArtifactAvailability({ ...identity, sha256: 'b'.repeat(64) }, source))
            .resolves.toEqual({ ok: false, reason: 'artifact_identity_mismatch' });
        expect(github.requests).toEqual([]);

        const archive = await serve(server, archiveName);
        expect(archive.registered).toBe(true);
        expect(archive.response.statusCode).toBe(200);
        expect(archive.response.rawPayload.equals(archiveBytes)).toBe(true);
        expect((await serve(server, `${checksumsName}.minisig`)).response.statusCode).toBe(200);
        for (const refused of ['../runner/' + archiveName, 'operator.key', '.hidden', 'happier-runner-v0.3.0-linux-x64.zip.part']) {
            expect((await serve(server, refused)).response.statusCode).toBe(404);
        }
    });

    it('refuses a source publication signed by a key this build does not carry', async () => {
        const server = await buildServer('stranger-key', {
            __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__: JSON.stringify(stranger.publicKeyFile),
            __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: JSON.stringify(publicationDir),
        });
        const source = { fetchImpl: githubAbsent().fetchImpl, sourcePublicationBaseUrl: BASE_URL };
        await expect(server.availability.readPublishedRunnerArtifacts(source)).resolves.toEqual([]);
        await expect(server.availability.resolveRunnerArtifactAvailability(identity, source))
            .resolves.toEqual({ ok: false, reason: 'publication_invalid' });
        // Nothing the build cannot verify is served either.
        expect((await serve(server, archiveName)).response.statusCode).toBe(404);
    });

    it('keeps the rolling publication visible while the next build is waiting for a signature', async () => {
        const buildChecksums = 'checksums-happier-runner-v0.3.1.txt';
        await writeFile(join(publicationDir, buildChecksums), '');
        try {
            const server = await buildServer('unsigned-next-build', {
                __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__: JSON.stringify(operator.publicKeyFile),
                __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: JSON.stringify(publicationDir),
            });
            const source = { fetchImpl: githubAbsent().fetchImpl, sourcePublicationBaseUrl: BASE_URL };
            await expect(server.availability.readPublishedRunnerArtifacts(source)).resolves.toMatchObject([{ identity }]);
            await expect(server.availability.resolveRunnerArtifactAvailability({ ...identity, version: '0.3.1' }, source))
                .resolves.toEqual({ ok: false, reason: 'not_published' });
        } finally {
            await rm(join(publicationDir, buildChecksums));
        }
    });
});
