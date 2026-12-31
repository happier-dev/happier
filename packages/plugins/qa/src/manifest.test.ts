import { accessSync, readFileSync } from 'node:fs';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { describe, expect, it } from 'vitest';

import * as authorEntry from './index.js';

describe('QA plugin package', () => {
    it('exposes an activation function for the Store author entry', () => {
        expect(typeof authorEntry.activate).toBe('function');
    });

    it('registers an opt-in native App page in the rail', () => {
        const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        expect(pkg.happier).toMatchObject({ bundled: false, manifest: '.happier-plugin/plugin.json' });
        const parsed = parsePluginManifest(authorEntry.manifest);
        expect(parsed).toMatchObject({ ok: true, manifest: {
            id: 'happier.qa',
            version: pkg.version,
            contributes: { ui: {
                views: [{ container: 'appPage', target: { kind: 'app' }, placement: { kind: 'rail' }, title: { key: 'plugins.qa.title', fallback: 'QA' }, renderer: 'qa-native' }],
                renderers: [{ id: 'qa-native', kind: 'reactNative', artifact: 'qa-page', requiredHostMethods: ['executeAction', 'openNewSession', 'replacePageLocation'] }],
            } },
        } });
        // Agents get the skill from the packed plugin, so the folder has to travel with it.
        expect(parsed).toMatchObject({ manifest: { contributes: { skills: expect.arrayContaining([
            { id: 'qa-test-data', directory: 'skills/qa-test-data', description: expect.any(String) },
            { id: 'explore-app', directory: 'skills/explore-app', description: expect.any(String) },
        ]) } } });
        expect(pkg.files).toContain('skills');
        expect(readFileSync(new URL('../skills/qa-test-data/SKILL.md', import.meta.url), 'utf8')).toMatch(/^---\nname: qa-test-data\n/u);
        expect(readFileSync(new URL('../skills/explore-app/SKILL.md', import.meta.url), 'utf8')).toMatch(/^---\nname: explore-app\n/u);
        // Every language the App speaks has every string of this page.
        const { resources = [] } = (parsed as { manifest: { contributes: { resources?: { path: string }[] } } }).manifest.contributes;
        const keys = resources.map(({ path }) => Object.keys(JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))).sort());
        expect(keys).toHaveLength(12);
        expect(new Set(keys.map(names => names.join())).size).toBe(1);
        accessSync(new URL(pkg.exports['./happier-plugin-ui/qa-page'], new URL('../', import.meta.url)));
    });
});
