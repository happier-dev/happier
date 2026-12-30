import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import { getModelPackCatalogEntry } from '@happier-dev/protocol';

export async function startSherpaModelManifestServer(packId: string): Promise<Readonly<{
    server: Server;
    manifestUrl: string;
}>> {
    const pack = getModelPackCatalogEntry(packId);
    if (!pack || pack.runtimeFamily === 'transformers_onnx') {
        throw new Error(`Missing Sherpa catalog entry for ${packId}`);
    }
    const paths = [
        ...Object.values(pack.runtimeArtifacts).map(artifact =>
            artifact.type === 'directory_prefix' ? `${artifact.path}/fixture` : artifact.path),
        ...(pack.supportArtifacts ?? []).map(artifact => artifact.path),
    ];
    const assets = new Map(paths.map(path => [path, Buffer.from(`fake-voice-asset:${path}`)]));
    const server = createServer();
    await new Promise<void>((ready, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', ready);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
        server.close();
        throw new Error('Missing fixture manifest server address');
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;
    server.on('request', (request, response) => {
        if (request.url === '/manifest.json') {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({
                packId: pack.packId,
                kind: pack.kind,
                model: pack.model,
                version: '2026-06-29',
                files: Array.from(assets, ([path, bytes]) => ({
                    path,
                    url: `${baseUrl}/${path}`,
                    sha256: createHash('sha256').update(bytes).digest('hex'),
                    sizeBytes: bytes.byteLength,
                })),
            }));
            return;
        }
        const bytes = assets.get(request.url?.slice(1) ?? '');
        if (bytes) {
            response.writeHead(200, { 'content-length': bytes.byteLength });
            response.end(bytes);
            return;
        }
        response.writeHead(404).end();
    });
    return { server, manifestUrl: `${baseUrl}/manifest.json` };
}
