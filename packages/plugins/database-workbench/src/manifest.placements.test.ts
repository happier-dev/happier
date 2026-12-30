import { expect, it } from 'vitest';
import { collectionMigrations, readManifest } from './daemon.js';
import { PLUGIN_MANIFEST, collectionMigrations as authoredCollectionMigrations } from './manifest.js';

const destinations = () => (PLUGIN_MANIFEST.contributes.ui?.views ?? [])
    .filter(view => view.container === 'rightSidebarTab' || view.container === 'detailsTab');

it('registers both Database and Insights rail and details destinations for Session and Project', () => {
    for (const kind of ['session', 'project']) {
        const scoped = destinations().filter(view => view.target.kind === kind && !view.id.startsWith('sqlite-'));
        expect(scoped.filter(view => view.container === 'rightSidebarTab')).toHaveLength(2);
        expect(scoped.filter(view => view.container === 'detailsTab')).toHaveLength(2);
    }
});

it('marks each database destination with the database glyph and Insights with the chart, never the generic plugin one', () => {
    const views = destinations();
    expect(views).toHaveLength(10);
    for (const view of views) {
        expect('icon' in view ? view.icon : undefined).toBe(view.id.startsWith('insights-') ? 'chart' : 'database');
    }
});

it('marks the Workbench app page with the database glyph in tabs and the phone bar', () => {
    const page = (PLUGIN_MANIFEST.contributes.ui?.views ?? []).find(view => view.container === 'appPage');
    expect(page && 'icon' in page ? page.icon : undefined).toBe('database');
});

it('keeps the authored manifest and Collection callbacks available to the daemon migration reader', () => {
    expect(readManifest()).toEqual(PLUGIN_MANIFEST);
    expect(collectionMigrations).toEqual(authoredCollectionMigrations);
});
