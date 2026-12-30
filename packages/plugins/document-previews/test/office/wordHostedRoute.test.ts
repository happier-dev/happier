import { expect, test } from 'vitest';

import { manifest } from '../../src/manifest.js';
import { readOfficeFile } from '../../src/office/page/readOfficeFile.js';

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
    expect(readOfficeFile({ launchInput: wordFile })).toEqual({
        ref: wordFile.ref, source: { ...wordFile.workspaceFile, kind: 'workspaceFile' }, format: 'docx',
    });
});
