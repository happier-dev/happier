import { expect, test } from 'vitest';

import { manifest } from '../../src/manifest.js';
import { readKeptWordReview, readOfficeFile } from '../../src/office/page/readOfficeFile.js';

const wordFile = {
    ref: { kind: 'workspaceFile', handle: 'opaque-word' } as const,
    workspaceFile: { workspaceId: 'word-checkout', machineId: 'word-machine', path: 'letters/Returned.DOCX' },
};

test('opens workspace Word through its dedicated hosted page and keeps the passive viewer as fallback', () => {
    const ui = manifest.contributes.ui;
    for (const kind of ['project', 'session']) {
        expect(ui.views.find(view => view.id === `docx-${kind}-file`)).toMatchObject({
            renderer: 'office-docx', fallbackRenderers: ['docx'],
        });
    }
    expect(ui.renderers.find(renderer => renderer.id === 'office-docx')).toMatchObject({
        kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'office-docx' },
    });
    expect(readOfficeFile({ launchInput: { ...wordFile, authorName: 'Ada Lane' } })).toEqual({
        ref: wordFile.ref, source: { ...wordFile.workspaceFile, kind: 'workspaceFile' }, format: 'docx', authorName: 'Ada Lane',
    });
});

test('kept Word uses the hosted page and opens the two exact editions with the admitted Artifact source', () => {
    const { views, renderers } = manifest.contributes.ui;
    expect(renderers.find(renderer => renderer.id === 'office-kept-word')).toMatchObject({
        kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'office-docx' },
    });
    expect(views?.find(view => view.id === 'docx-app-file')).toMatchObject({ renderer: 'office-kept-word', target: { kind: 'app' } });
    expect(views?.find(view => view.id === 'xlsx-app-file')).toMatchObject({ renderer: 'office-xlsx-kept', fallbackRenderers: ['xlsx'] });

    const ref = { kind: 'artifact', handle: 'after-edition' } as const;
    const beforeRef = { kind: 'artifact', handle: 'before-edition' } as const;
    const reviewRef = { kind: 'artifact', handle: 'review' } as const;
    const source = { kind: 'artifact', artifactId: 'letter', revision: '6' } as const;
    const launchInput = { ref, source, reviewRef, authorName: 'Ada Lane' };
    expect(readOfficeFile({ launchInput: { ...launchInput, writable: true } })).toEqual({
        format: 'docx', ref, source, reviewRef, authorName: 'Ada Lane', inspectArtifactReview: true,
    });
    expect(readOfficeFile({ launchInput })).toEqual({ format: 'docx', ref, source, reviewRef, authorName: 'Ada Lane' });

    const change = {
        changeId: 'a1b2c3d4-1234-4321-8765-123456789abc',
        source: { ...source, revision: '5' },
        before: { revision: '5', sha256: 'a'.repeat(64) },
        after: { sha256: 'b'.repeat(64) },
        changes: [], consequences: [], notices: [],
    };
    const named = { ...change, source, after: { ...change.after, revision: '6' } };
    expect(readKeptWordReview({ change, beforeRef }, source, ref)).toEqual({ change: named, beforeRef });
    expect(readKeptWordReview({ change, beforeFailure: 'earlier_version_gone' }, source, ref)).toEqual({ change: named, beforeFailure: 'earlier_version_gone' });
    expect(readKeptWordReview({ change: { ...change, source: { ...source, artifactId: 'someone-else' } }, beforeRef }, source, ref)).toEqual({});
    expect(readKeptWordReview({}, source, ref)).toEqual({});
});

test.each(['docx', 'xlsx'] as const)('mounts a writable kept %s review without a change marker', format => {
    const ref = { kind: 'artifact', handle: 'head' } as const;
    const source = { kind: 'artifact', artifactId: 'kept-file', revision: '6' } as const;
    const launchInput = { ref, source, format };
    expect(readOfficeFile({ launchInput: { ...launchInput, writable: true } })).toEqual({
        format, ref, source, inspectArtifactReview: true,
    });
    expect(readOfficeFile({ launchInput: { ...launchInput, writable: false } })).toEqual({ format, ref, source });
});

test.each(['docx', 'xlsx', 'pptx'] as const)("reads a refused save of a kept %s as a draft, never as the Document's own version", format => {
    const ref = { kind: 'artifact', handle: 'draft' } as const;
    const source = { kind: 'artifact', artifactId: 'kept-file', revision: '6' } as const;
    expect(readOfficeFile({ launchInput: { ref, source, format, readOnlySnapshot: true } })).toEqual({ format, ref, source, readOnlySnapshot: true });
});
