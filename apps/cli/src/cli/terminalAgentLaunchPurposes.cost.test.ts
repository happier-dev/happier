import * as fs from 'node:fs';
import { statSync } from 'node:fs';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveDirectCliConnectedServiceBindings } from '@/cli/connectedServices/resolveDirectCliConnectedServiceBindings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

it('loads the selected Agent and tool purpose manifests while retaining a saved tool binding', async () => {
    const credentials = { token: 'terminal-purpose-selection', encryption: null };
    const home = 'https://terminal-purpose-selection.example';
    const github = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
    const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
            settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: {
            status: 'present', revision: 32, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
                purpose: { consumer: { pluginId: github.pluginId, localId: 'gh' }, purpose: 'github.cli' },
                target: { kind: 'group', service: github, groupId: 'saved-tool-account' },
            }] } } },
        } };
        throw new Error(`Unexpected Home request: ${path}`);
    });
    const opens = vi.spyOn(fs, 'openSync');
    try {
        const resolved = await runWithServerHttpBaseUrl(home, async () => {
            setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
                settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
            return await resolveDirectCliConnectedServiceBindings({ agentId: 'claude', credentials,
                authRaw: undefined, authJsonRaw: undefined });
        });
        expect(resolved?.connectedServices.bindingsByServiceId).toMatchObject({
            'happier.scm.forge.github/github-account': { source: 'connected', selection: 'group', groupId: 'saved-tool-account' },
            'happier.agent.claude/claude-subscription': { source: 'native' },
        });
        const manifests = [...new Set(opens.mock.calls.map(([path]) => String(path))
            .filter(path => /bundled-plugin-manifests[\\/]/.test(path)))];
        const bytes = manifests.reduce((sum, path) => sum + statSync(path).size, 0);
        console.info(`Direct Agent launch manifest assets: ${manifests.length} files, ${bytes} bytes on disk`);
        expect(manifests.map(path => path.split(/[\\/]/).at(-1))).toEqual(expect.arrayContaining(['claude.json', 'scm-github.json']));
        expect(manifests.some(path => path.endsWith('codex.json'))).toBe(false);
    } finally {
        opens.mockRestore();
        get.mockRestore();
        resetActiveAccountSettingsSnapshotForTests();
    }
});
