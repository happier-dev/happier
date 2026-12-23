import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { manifest } from '../src/manifest.ts';
import { matchOpenableContentViewerV1 } from '../../../protocol/src/plugins/openableContentViewerV1.ts';
test('defaults to the Asciinema viewer in Session and Project files after installation', () => {
    const parsed = parsePluginManifest(manifest);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    const viewers = manifest.contributes?.openableContentViewers ?? [];
    const file = { contentClass: 'text', mimeType: 'text/plain', extension: '.cast' };
    const views = manifest.contributes.ui.views;
    const matches = viewers.flatMap((viewer) => {
        if (!matchOpenableContentViewerV1(viewer, file)) return [];
        const view = views.find(candidate => candidate.id === viewer.destination);
        assert.equal(view?.container, 'detailsTab');
        assert.equal(view?.instancePolicy, 'singleton');
        assert.equal(viewer.defaultForExtensions, true);
        assert.equal(matchOpenableContentViewerV1(viewer, { ...file, extension: '.txt' }), null);
        return [[view.target.kind, viewer.id, view.id]];
    });
    assert.deepEqual(matches.sort(), [
        ['project', 'cast-project', 'recording-project'],
        ['session', 'cast', 'recording'],
    ]);
});
