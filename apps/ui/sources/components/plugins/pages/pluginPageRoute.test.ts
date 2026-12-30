import { afterEach, describe, expect, it, vi } from 'vitest';
import { adoptHomeProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { appendPluginPageRouteSubPath, buildPluginPageRoutePath, buildPluginAppPageRoutePath, buildPluginPageWebRecoveryUrl, buildPluginPageWebRecoveryUrlForHome, parsePluginAppPageRoutePath, buildPluginMachinePageRoutePath, buildPluginProjectPageRoutePath, pluginPageTargetKey } from './pluginPageRoute';

describe('host plugin page route generation', () => {
    it('reopens the same Project and Design Artifact in an independently authenticated browser', () => {
        const path = buildPluginProjectPageRoutePath({ workspaceRefId: 'ref/one', pluginId: 'happier.design',
            localId: 'design', subPath: 'work/artifact-1', serverId: 'home-one', rawWorktreeId: 'tree-one' });
        const href = buildPluginPageWebRecoveryUrl(path, 'https://account:secret@home.example.test?bearer=hidden#account-key');
        const url = new URL(href!);

        expect(url.origin).toBe('https://home.example.test');
        expect(url.pathname).toBe('/projects/ref%2Fone/plugins/happier.design/design/work/artifact-1');
        expect([...url.searchParams]).toEqual([
            ['serverId', 'home-one'], ['worktreeId', 'tree-one'], ['server', 'https://home.example.test'],
        ]);
        expect(url.hash).toBe('');
        expect(href).not.toContain('secret');
        expect(buildPluginPageWebRecoveryUrl('//unrelated.example.test/plugins/notes', 'https://home.example.test')).toBeNull();
    });

    it('opens the separate web client configured for a Home under a path', () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({
            home: { url: 'https://gateway.example.test/home', webappUrl: 'https://app.example.test' },
        }));
        try {
            const url = new URL(buildPluginPageWebRecoveryUrl('/plugins/acme.notes', 'https://gateway.example.test/home/')!);
            expect(url.origin).toBe('https://app.example.test');
            expect(url.searchParams.get('server')).toBe('https://gateway.example.test/home');
            // Another Home behind the same gateway still opens at its own address.
            expect(new URL(buildPluginPageWebRecoveryUrl('/plugins/acme.notes', 'https://gateway.example.test/other')!).origin)
                .toBe('https://gateway.example.test');
        } finally { vi.unstubAllEnvs(); }
    });

    describe('for a saved Home', () => {
        afterEach(() => resetServerProfilesRuntimeForTests());

        it('opens the browser at the address this device uses for a Home kept at the address entered', async () => {
            const advertised = 'https://home.tailnet.example.ts.net:53443';
            const kept = 'http://127.0.0.1:53288';
            const profile = await adoptHomeProfile({
                descriptor: { serverUrl: advertised, canonicalServerUrl: advertised, homeServerIdentityId: 'srv_kept_plugin' },
                source: 'url',
                addressSelection: { serverIdentityId: 'srv_kept_plugin', enteredUrl: kept, canonicalServerUrl: advertised, useCanonical: false },
            });
            const url = new URL(buildPluginPageWebRecoveryUrlForHome('/plugins/acme.notes', profile)!);

            expect(url.origin).toBe(new URL(kept).origin);
            expect(url.searchParams.get('server')).toBe(kept);
        });
    });

    it('keeps a contextual plugin page inside its opened Review and separates launch custody', () => {
        const target = { kind: 'app' as const, context: { kind: 'review' as const, reviewId: 'review/one' } };
        expect(buildPluginPageRoutePath({ ...target, pluginId: 'acme.notes', localId: 'overview',
            subPath: 'findings/one two', view: 'detail' }))
            .toBe('/reviews/review%2Fone?pluginId=acme.notes&localId=overview&pluginPath=findings%2Fone+two&view=detail');
        expect(pluginPageTargetKey(target)).not.toBe(pluginPageTargetKey({ kind: 'app' }));
        expect(pluginPageTargetKey(target)).not.toBe(pluginPageTargetKey({ ...target,
            context: { kind: 'review', reviewId: 'review/two' } }));
    });
    it('round-trips a resource subpath containing slashes through the public route builder', () => {
        const resource = { kind: 'pullRequest', url: 'https://github.com/happier-dev/triage-qa-sandbox/pull/63' };
        const subPath = `resource/${encodeURIComponent(JSON.stringify(resource))}`;
        const destination = { pluginId: 'happier.triage', localId: 'triage', subPath };
        const route = buildPluginAppPageRoutePath(destination);
        const restored = parsePluginAppPageRoutePath(route);
        expect(restored).toEqual(destination);
        expect(buildPluginAppPageRoutePath(restored!)).toBe(route);
        expect(JSON.parse(decodeURIComponent(restored!.subPath.slice('resource/'.length)))).toEqual(resource);
    });
    it('addresses a Machine destination inside its existing Machine page and keeps Homes distinct', () => {
        const target = { kind: 'machine' as const, serverId: 'home/one', machineId: 'machine/one' };
        const route = buildPluginMachinePageRoutePath({ ...target, pluginId: 'acme.notes', localId: 'notes', subPath: 'runs/one two' });
        expect(route).toBe('/machines/machine%2Fone?serverId=home%2Fone&tab=plugin&pluginId=acme.notes&localId=notes&pluginPath=runs%2Fone%20two');
        expect(pluginPageTargetKey(target)).not.toBe(pluginPageTargetKey({ ...target, serverId: 'another-home' }));
        expect(pluginPageTargetKey(target)).not.toBe(pluginPageTargetKey({ ...target, machineId: 'another-machine' }));
        expect(() => buildPluginMachinePageRoutePath({ ...target, pluginId: 'acme.notes', localId: 'notes', subPath: '../other' })).toThrow();
    });
    it('keeps the existing app path grammar and qualifies the Project checkout without private builtin selections', () => {
        expect(buildPluginAppPageRoutePath({ pluginId: 'acme.notes', localId: 'notes', subPath: 'runs/one two' }))
            .toBe('/plugins/acme.notes/notes/runs/one%20two');
        // A declared view a lens apart rides in the query; the page's own view leaves the path as it was.
        expect(buildPluginAppPageRoutePath({ pluginId: 'acme.notes', localId: 'notes', subPath: 'tasks,mine', view: 'tasks' }))
            .toBe('/plugins/acme.notes/notes/tasks%2Cmine?view=tasks');
        expect(buildPluginAppPageRoutePath({ pluginId: 'acme.notes', localId: 'notes', subPath: 'runs', view: 'notes' }))
            .toBe('/plugins/acme.notes/notes/runs');
        const root = buildPluginProjectPageRoutePath({ workspaceRefId: 'ref/one', pluginId: 'acme.notes', localId: 'notes',
            serverId: 'home-one', rawWorktreeId: 'tree-one', rawActiveRootPath: '/ignored' });
        expect(root).toBe('/projects/ref%2Fone/plugins/acme.notes/notes?serverId=home-one&worktreeId=tree-one');
        expect(appendPluginPageRouteSubPath(root, 'runs/one two/page'))
            .toBe('/projects/ref%2Fone/plugins/acme.notes/notes/runs/one%20two/page?serverId=home-one&worktreeId=tree-one');
        expect(() => appendPluginPageRouteSubPath(root, '../another')).toThrow();
    });
});
