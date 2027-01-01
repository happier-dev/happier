import { randomUUID } from 'node:crypto';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import type { LightMyRequestResponse } from 'fastify';

import type { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';

// A small JPEG distinct from the ordinary Design package content.
export const designCoverFixtureJpeg = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABwEBAQAAAAAAAAAAAAAAAAAABAUQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAACAAIDASIAAhEAAxEA/9oADAMBAAIRAxEAPwC5AJpL/9k=';

export async function uploadDesignCoverFixture(app: Pick<ReturnType<typeof createAuthenticatedTestApp>, 'inject'>, input: {
    artifactId: string;
    bodyVersion?: number;
    blobId?: string;
    headers?: Record<string, string>;
    key?: Uint8Array;
}): Promise<{
    response: LightMyRequestResponse;
    picture: { artifactId: string; bodyVersion: number; jpeg: string; aspects: number[]; frameCount: number };
    bytes: Buffer;
    blobId: string;
}> {
    const { artifactId, bodyVersion = 1, blobId = randomUUID(), headers, key } = input;
    const picture = { artifactId, bodyVersion, jpeg: designCoverFixtureJpeg, aspects: [1], frameCount: 1 };
    const bytes = key ? Buffer.from(await sealSessionDataKeyBundleV0(picture, key)) : Buffer.from(JSON.stringify(picture));
    const metadata = { kind: 'design-cover', t: key ? 'encrypted' : 'plain', artifactId, bodyVersion, blobId, sizeBytes: bytes.length };
    const response = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
        headers: { ...headers, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
        payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), bytes]),
    });
    return { response, picture, bytes, blobId };
}
