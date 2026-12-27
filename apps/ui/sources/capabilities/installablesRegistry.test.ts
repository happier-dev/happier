import { describe, expect, it, vi } from 'vitest';
import {
    AZ_INSTALLABLE_DESCRIPTOR,
    COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR,
    COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR,
    INSTALLABLES_CATALOG,
    LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR,
    projectInstallableContribution,
} from '@happier-dev/protocol/installables';
import { type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { getInstallablesRegistryEntries } from './installablesRegistry';

describe('getInstallablesRegistryEntries', () => {
    it('uses the selected contribution capability even when its key matches a released installable', () => {
        const [entry] = getInstallablesRegistryEntries({ projectedInstallables: [{
            id: 'selected-runtime',
            key: 'codex-acp',
            capabilityId: 'dep.selected-runtime',
            sourceKind: 'github_release_binary',
            display: { name: 'Selected runtime' },
            defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
            experimental: false,
        }] });
        if (!entry) throw new Error('Missing selected runtime');
        const data = { installed: true, installedVersion: '1.0.0', sourceKind: 'github_release_binary', lastInstallLogPath: null, lastBackgroundUpdateCheckAtMs: null };
        const result = { ok: true, checkedAt: 1, data } as const;
        expect(entry.getDetectResult({ 'dep.selected-runtime': result })).toBe(result);
        expect(entry.getStatus({ 'dep.selected-runtime': result })).toBe(data);
        expect(entry.buildLatestVersionDetectRequest()).toEqual({ requests: [{
            id: 'dep.selected-runtime', params: { includeLatestVersion: true, onlyIfInstalled: true },
        }] });
    });

    it('gives a projected tool keyed like an object member its generic presentation', () => {
        const [entry] = getInstallablesRegistryEntries({ projectedInstallables: [{
            id: 'constructor',
            key: 'constructor',
            capabilityId: 'dep.constructor',
            sourceKind: 'github_release_binary',
            display: { name: 'Constructor tool' },
            defaultPolicy: { autoInstallWhenNeeded: false, autoUpdateMode: 'notify' },
            experimental: false,
        }] });
        expect(entry?.title).toBe('Constructor tool');
        expect(entry?.buildLatestVersionDetectRequest().requests).toHaveLength(1);
    });

    it.each([
        AZ_INSTALLABLE_DESCRIPTOR,
        COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR,
        COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR,
        LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR,
    ])('retains descriptor-owned presentation for $key in the catalog fallback', (descriptor) => {
        const entry = getInstallablesRegistryEntries().find((candidate) => candidate.key === descriptor.key);
        expect(entry).toMatchObject({
            title: descriptor.display.name,
            subtitle: descriptor.display.subtitle ?? descriptor.description,
            iconName: descriptor.ui?.iconName ?? 'terminal',
            setupUrl: descriptor.ui?.setupUrl ?? null,
        });
    });

    it('uses the descriptor purpose when a projected tool has no separate subtitle', () => {
        const descriptor = COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR;
        const entries = getInstallablesRegistryEntries({ projectedInstallables: [projectInstallableContribution({
            owner: { provenance: 'built_in', ownerId: 'happier.core' },
            descriptor,
        })] });
        expect(entries[0]?.subtitle).toBe(descriptor.description);
    });

    it('refreshes a carried-forward version check using its own timestamp', () => {
        const now = new Date('2026-02-08T00:00:00.000Z').getTime();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const entry = getInstallablesRegistryEntries().find(candidate => candidate.key === AZ_INSTALLABLE_DESCRIPTOR.key);
            if (!entry) throw new Error('Missing declared installable');
            expect(entry.shouldPrefetchLatestVersion({
                requireExistingResult: true,
                result: { ok: true, checkedAt: now, data: {} },
                data: {
                    installed: true,
                    installedVersion: '1.0.0',
                    sourceKind: 'manual_only',
                    lastInstallLogPath: null,
                    lastBackgroundUpdateCheckAtMs: null,
                    latestVersionCheck: {
                        ok: true, latestVersion: '1.0.1', label: 'v1.0.1',
                        checkedAt: now - 2 * 24 * 60 * 60 * 1000,
                    },
                },
            })).toBe(true);
        } finally { clock.mockRestore(); }
    });

    it.each(['local-embeddings', 'local-voice-runtime', 'difftastic', 'ripgrep', 'zellij', 'cliproxyapi-managed', 'iroh-native'] as const)('exposes %s for offline preinstallation without version polling', (key) => {
        const entry = getInstallablesRegistryEntries().find((candidate) => candidate.key === key);
        expect(entry).toBeDefined();
        if (!entry) throw new Error(`Missing installable: ${key}`);

        const data = {
            installed: true,
            installedVersion: '0.2.12',
            sourceKind: 'first_party_runtime',
            lastInstallLogPath: null,
            lastBackgroundUpdateCheckAtMs: null,
        };
        const result = { ok: true, checkedAt: 1, data } as const;
        const results = { [entry.capabilityId]: result };

        expect(entry.getStatus(results)).toEqual(data);
        expect(entry.getDetectResult(results)).toEqual(result);
        expect(entry.getStatus(undefined)).toBeNull();
        expect(entry.getStatus({ [entry.capabilityId]: { ok: false, checkedAt: 1, error: { message: 'Unavailable' } } })).toBeNull();
        expect(entry.shouldPrefetchLatestVersion({ result, data })).toBe(false);
        expect(entry.buildLatestVersionDetectRequest()).toEqual({ requests: [{ id: `dep.${key}` }] });
        expect(entry.defaultPolicy).toEqual({ autoInstallWhenNeeded: true, autoUpdateMode: 'off' });

        const projected = getInstallablesRegistryEntries({
            projectedInstallables: [{
                id: key,
                key,
                capabilityId: `dep.${key}`,
                sourceKind: 'first_party_runtime',
                display: { name: key },
                defaultPolicy: { autoInstallWhenNeeded: true, autoUpdateMode: 'off' },
                experimental: false,
            }],
        });
        expect(projected).toHaveLength(1);
        expect(projected[0]?.shouldPrefetchLatestVersion({})).toBe(false);
        expect(projected[0]?.installLabels).toEqual({ install: 'Install', update: 'Update', reinstall: 'Reinstall' });
    });

    it('returns the expected built-in installables', () => {
        const entries = getInstallablesRegistryEntries();

        expect(entries.map((e) => e.key)).toEqual(INSTALLABLES_CATALOG.map((e) => e.key));
        expect(entries.map((e) => e.capabilityId)).toEqual(INSTALLABLES_CATALOG.map((e) => e.capabilityId));
        expect(entries.filter((e) => e.supportsManagedOverrideInstall).map((e) => e.key)).toEqual(['gh']);
        expect(entries.map((e) => e.defaultPolicy)).toEqual(INSTALLABLES_CATALOG.map((e) => e.defaultPolicy));
    });

    it('projects gh as an optional generic dependency', () => {
        const entries = getInstallablesRegistryEntries();
        const gh = entries.find((entry) => entry.key === 'gh');

        expect(gh).toEqual(expect.objectContaining({
            key: 'gh',
            kind: 'dep',
            capabilityId: 'dep.gh',
            supportsManagedOverrideInstall: true,
            experimental: false,
        }));
        expect(gh?.buildLatestVersionDetectRequest()).toEqual({
            requests: [{
                id: 'dep.gh',
                params: { includeLatestVersion: true, onlyIfInstalled: true },
            }],
        });
    });

    it('projects Azure CLI as a manual system dependency without managed override install', () => {
        const entries = getInstallablesRegistryEntries();
        const az = entries.find((entry) => entry.key === 'az');

        expect(az).toEqual(expect.objectContaining({
            key: 'az',
            kind: 'dep',
            capabilityId: 'dep.az',
            supportsManagedOverrideInstall: false,
            experimental: false,
        }));
        expect(az?.buildLatestVersionDetectRequest()).toEqual({
            requests: [{
                id: 'dep.az',
                params: { includeLatestVersion: true, onlyIfInstalled: true },
            }],
        });
    });

    it('includes projected plugin managed dependencies beyond the compatibility catalog with generic UI metadata', () => {
        const getEntries = getInstallablesRegistryEntries as (params?: {
            pluginProjection?: PluginProjectionV2;
        }) => readonly ReturnType<typeof getInstallablesRegistryEntries>[number][];
        const entries = getEntries({
            pluginProjection: {
                v: 2,
                generation: 1,
                installedPackagesById: {},
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                settingsById: {},
                diagnostics: [],
                familiesById: {
                    managedDependencies: {
                        family: 'managedDependencies',
                        entriesById: {
                            'acme-tool': {
                                id: 'acme-tool',
                                pluginId: 'acme.installables',
                                key: 'acme-tool',
                                capabilityId: 'dep.acme-tool',
                                sourceKind: 'manual_only',
                                display: {
                                    name: 'Acme Tool',
                                    subtitle: 'Tools for Acme workspaces',
                                },
                                description: 'Acme-owned install instructions.',
                                ui: {
                                    iconName: 'hammer-outline',
                                    setupUrl: 'https://docs.acme.test/tool/setup',
                                },
                                defaultPolicy: {
                                    autoInstallWhenNeeded: false,
                                    autoUpdateMode: 'notify',
                                },
                                experimental: false,
                            },
                        },
                    },
                },
            },
        });

        const acme = entries.find((entry) => entry.key === 'acme-tool');
        expect(acme).toEqual(expect.objectContaining({
            key: 'acme-tool',
            capabilityId: 'dep.acme-tool',
            title: 'Acme Tool',
            subtitle: 'Tools for Acme workspaces',
            // A token the app ships no glyph for still draws a mark: the generic tool glyph.
            iconName: 'terminal',
            setupUrl: 'https://docs.acme.test/tool/setup',
            installLabels: {
                install: 'Install',
                update: 'Update',
                reinstall: 'Reinstall',
            },
            installModal: {
                installTitle: 'Install Acme Tool?',
                updateTitle: 'Update Acme Tool?',
                reinstallTitle: 'Reinstall Acme Tool?',
                description: 'Acme-owned install instructions.',
            },
            supportsManagedOverrideInstall: false,
            defaultPolicy: {
                autoInstallWhenNeeded: false,
                autoUpdateMode: 'notify',
            },
        }));
        expect(JSON.stringify(acme)).not.toContain('codexAcp');
    });

    it('uses supplied projection entries as the source of truth instead of prepending compatibility catalog entries', () => {
        const entries = getInstallablesRegistryEntries({
            projectedInstallables: [{
                id: 'acme-tool',
                key: 'acme-tool',
                capabilityId: 'dep.acme-tool',
                sourceKind: 'manual_only',
                display: {
                    name: 'Acme Tool',
                },
                defaultPolicy: {
                    autoInstallWhenNeeded: false,
                    autoUpdateMode: 'notify',
                },
                experimental: false,
            }],
        });

        expect(entries.map((entry) => entry.key)).toEqual(['acme-tool']);
    });
});
