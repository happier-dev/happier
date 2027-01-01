import { expect, it } from 'vitest';

import { readArtifactExportContentV1 } from './artifactExportV1.js';

it('exports only the selected version’s content without its filing or return identifiers', async () => {
    const body = 'Release notes for version three';
    await expect(readArtifactExportContentV1({
        id: 'release-notes', header: {
            title: 'Release notes', projectKey: 'private-project', projectSourceId: 'private-source',
            returned: { v: 1, at: 3, by: { kind: 'session', id: 'private-session' }, bodyVersion: 3 },
        },
        body, revision: { headerVersion: 4, bodyVersion: 3 },
    })).resolves.toEqual({ ok: true, bytes: new TextEncoder().encode(body) });
});
