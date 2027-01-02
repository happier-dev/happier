import { describe, expect, it } from 'vitest';
import {
    PluginProjectionV2Schema,
    buildDeferredDaemonProjectionSections,
    type DaemonProjectionDeferredSectionsResponse,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { readDeferredProjection } from './machineProjectionSections';
import { mergeProjectionSections } from '@/agents/backendCatalog/mergeProjectionSections';
import {
    COMPOSER_HOST_PROJECTION_SECTIONS,
    SESSION_INBOX_RESOURCE_PROJECTION_SECTIONS,
    SESSION_PLUGIN_UI_SECTIONS,
    mountedPluginUiSections,
} from '@/sync/domains/plugins/ui/projectionSections';
import { createPluginUiProjectionUnionPublication } from '@/sync/domains/plugins/ui/projectionUnion';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { DAEMON_PROJECTION_SESSION_INBOX_RESOURCES } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

function buildRealisticSessionProjectionResponse() {
    const pad = 'x'.repeat(2_000);
    const actionsById: Record<string, unknown> = {
        'happier.triage/session-reply': {
            id: 'session-reply',
            pluginId: 'happier.triage',
            title: 'Reply in Session',
            occurrenceId: 'triage:1',
            scopes: ['session'],
            surfaces: ['ui'],
            placementBindings: ['message.menu'],
            execution: { target: 'daemon' },
            dangerLevel: 'safe',
            available: true,
        },
        'happier.triage/slash-summarize': {
            id: 'slash-summarize',
            pluginId: 'happier.triage',
            title: 'Summarize',
            occurrenceId: 'triage:1',
            scopes: ['global'],
            surfaces: ['ui'],
            placementBindings: [],
            slash: { tokens: ['/summarize'] },
            execution: { target: 'daemon' },
            dangerLevel: 'safe',
            available: true,
        },
        'happier.triage/open-picker': {
            id: 'open-picker',
            pluginId: 'happier.triage',
            title: 'Open Picker',
            occurrenceId: 'triage:1',
            scopes: ['global'],
            surfaces: ['ui'],
            placementBindings: [],
            execution: { target: 'daemon' },
            dangerLevel: 'safe',
            available: true,
        },
    };
    // Simulate a heavy plugin (like GitHub) that enters sessionPluginIds via 1 Session surfacePlacement
    // while owning 60 non-Session Actions and 30 React Native bundle artifactGraphs.
    for (let i = 0; i < 60; i++) {
        actionsById[`happier.scm.forge.github/repo-op-${i}`] = {
            id: `repo-op-${i}`,
            pluginId: 'happier.scm.forge.github',
            title: `Repo op ${i}`,
            description: pad,
            occurrenceId: 'gh:1',
            scopes: ['global'],
            surfaces: ['ui'],
            placementBindings: [],
            execution: { target: 'daemon' },
            dangerLevel: 'safe',
            available: true,
        };
    }

    const pluginUiEntries: Record<string, unknown> = {
        'surfacePlacement:happier.scm.forge.github:session-ci': {
            id: 'surfacePlacement:happier.scm.forge.github:session-ci',
            pluginId: 'happier.scm.forge.github',
            contributionKind: 'surfacePlacement',
            occurrenceId: 'gh:1',
            binding: normalizePluginUiDestinationBindingV1({
                pluginId: 'happier.scm.forge.github',
                destinationId: 'session-ci',
                rendererId: 'ci-bundle',
                availableRendererIds: ['ci-bundle'],
                container: 'rightSidebarTab',
                target: { kind: 'session' },
            }),
            availability: { state: 'available' },
        },
        'surfacePlacement:happier.db:services-db': {
            id: 'surfacePlacement:happier.db:services-db',
            pluginId: 'happier.db',
            contributionKind: 'surfacePlacement',
            occurrenceId: 'db:1',
            binding: normalizePluginUiDestinationBindingV1({
                pluginId: 'happier.db',
                destinationId: 'services-db',
                rendererId: 'db-bundle',
                availableRendererIds: ['db-bundle'],
                container: 'servicesPanel',
                target: { kind: 'services' },
            }),
            availability: { state: 'available' },
        },
        'surfacePlacement:happier.browser:browser-panel': {
            id: 'surfacePlacement:happier.browser:browser-panel',
            pluginId: 'happier.browser',
            contributionKind: 'surfacePlacement',
            occurrenceId: 'br:1',
            binding: normalizePluginUiDestinationBindingV1({
                pluginId: 'happier.browser',
                destinationId: 'browser-panel',
                rendererId: 'br-bundle',
                availableRendererIds: ['br-bundle'],
                container: 'browserPanel',
                target: { kind: 'browser', browserViewIdPath: '/browser/viewId' },
            }),
            availability: { state: 'available' },
        },
        'surfacePlacement:happier.scm.forge.github:app-repos': {
            id: 'surfacePlacement:happier.scm.forge.github:app-repos',
            pluginId: 'happier.scm.forge.github',
            contributionKind: 'surfacePlacement',
            occurrenceId: 'gh:1',
            binding: normalizePluginUiDestinationBindingV1({
                pluginId: 'happier.scm.forge.github',
                destinationId: 'app-repos',
                rendererId: 'repos-bundle',
                availableRendererIds: ['repos-bundle'],
                container: 'appPage',
                target: { kind: 'app' },
            }),
            availability: { state: 'available' },
        },
        'translations:happier.triage': {
            id: 'translations:happier.triage',
            pluginId: 'happier.triage',
            contributionKind: 'translations',
            occurrenceId: 'triage:1',
            locales: ['en'],
            bundles: { en: { title: 'Triage' } },
        },
        'sessionHeaderAction:happier.triage:header-sync': {
            id: 'sessionHeaderAction:happier.triage:header-sync',
            pluginId: 'happier.triage',
            contributionKind: 'sessionHeaderAction',
            occurrenceId: 'triage:1',
            title: 'Sync',
            action: { pluginId: 'happier.triage', localId: 'open-picker' },
        },
    };
    for (let i = 0; i < 30; i++) {
        pluginUiEntries[`reactNativeBundle:happier.scm.forge.github:bundle-${i}`] = {
            id: `reactNativeBundle:happier.scm.forge.github:bundle-${i}`,
            pluginId: 'happier.scm.forge.github',
            contributionId: `bundle-${i}`,
            contributionKind: 'reactNativeBundle',
            occurrenceId: 'gh:1',
            artifactGraph: { entry: `bundle-${i}.js`, note: pad },
        };
    }

    const resourcesById: Record<string, unknown> = {
        'happier.triage/session-inbox': {
            id: 'session-inbox',
            pluginId: 'happier.triage',
            occurrenceId: 'triage:1',
            resourceKind: 'asset',
            scope: 'session',
            execution: { target: 'daemon' },
            sessionInbox: { detailResourceId: 'session-inbox-detail' },
        },
    };
    for (let i = 0; i < 20; i++) {
        resourcesById[`happier.unrelated.${i}/catalog`] = {
            id: 'catalog',
            pluginId: `happier.unrelated.${i}`,
            occurrenceId: `u${i}:1`,
            resourceKind: 'asset',
            path: `/assets/catalog-${i}/${pad.slice(0, 200)}`,
        };
    }

    const connectedAccounts: Record<string, unknown> = {};
    for (let i = 0; i < 15; i++) {
        connectedAccounts[`happier.conn.${i}/acct`] = {
            id: 'acct',
            serviceId: 'acct',
            pluginId: `happier.conn.${i}`,
            title: `Account ${i} ${pad}`,
            provenance: 'external',
            sourceKind: 'installed',
            authentication: {
                defaultModeId: 'oauth',
                modes: [{
                    id: 'oauth',
                    kind: 'oauthAuthorizationCode',
                    callbackUrl: 'http://127.0.0.1:4000/auth/callback',
                    pkce: 'required',
                    outcomeReconciliation: 'providerCheck',
                }],
            },
            capabilities: [],
            availability: { state: 'available', reason: 'resolved' },
            diagnostics: [],
        };
    }

    const projection = PluginProjectionV2Schema.parse({
        v: 2,
        generation: 9,
        installedPackagesById: {
            'happier.triage': { id: 'happier.triage', displayName: 'Triage', enabled: true, source: { kind: 'local', locator: '/p/triage' } },
            'happier.scm.forge.github': { id: 'happier.scm.forge.github', displayName: 'GitHub', enabled: true, source: { kind: 'local', locator: '/p/gh' } },
        },
        actionsById,
        resourcesById,
        familiesById: {
            pluginUi: { family: 'pluginUi', entriesById: pluginUiEntries },
            connectedAccounts: { family: 'connectedAccounts', entriesById: connectedAccounts },
            composerControls: {
                family: 'composerControls',
                entriesById: {
                    'happier.triage/entries': {
                        id: 'happier.triage/entries',
                        pluginId: 'happier.triage',
                        identity: { pluginId: 'happier.triage', localId: 'entries' },
                        occurrenceId: 'triage:1',
                        definition: {
                            id: 'entries',
                            label: 'Entries',
                            icon: 'preview',
                            interaction: { kind: 'action', action: 'open-picker' },
                        },
                    },
                },
            },
        },
    });
    return { protocolVersion: 1 as const, projectionDigest: '9'.repeat(64), projection };
}

function buildRealisticSessionProjection() {
    return buildDeferredDaemonProjectionSections(
        buildRealisticSessionProjectionResponse(),
        { bindingOverlay: true },
    );
}

async function measureHydration(
    built: ReturnType<typeof buildDeferredDaemonProjectionSections>,
    sections: readonly string[],
    manifestOverride?: DaemonProjectionDeferredSectionsResponse,
) {
    let rpcCount = 1;
    let wireBytes = 0;
    const manifest = manifestOverride ?? built.describe(sections);
    wireBytes += Buffer.byteLength(JSON.stringify(manifest), 'utf8');
    const hydrated = await readDeferredProjection({
        manifest,
        sections,
        held: new Map(),
        read: async (digest, offset, peers) => {
            rpcCount += 1;
            const reply = built.read(digest, offset, peers);
            wireBytes += Buffer.byteLength(JSON.stringify(reply), 'utf8');
            return reply;
        },
    });
    return { rpcCount, wireBytes, hydrated, manifest };
}

describe('narrow Session-open projection sections', () => {
    it('excludes non-Session Actions, RN bundles, and connectedAccounts on Session open while keeping slash, composer, and header actions', async () => {
        const built = buildRealisticSessionProjection();
        const sessionSections = [...new Set([...SESSION_PLUGIN_UI_SECTIONS, ...COMPOSER_HOST_PROJECTION_SECTIONS])];
        const baseline = await measureHydration(built, [
            'actionsById#@session',
            'familiesById.pluginUi#@session',
            'resourcesById#@session',
            'familiesById.connectedAccounts',
            'familiesById.composerControls',
        ]);
        const narrow = await measureHydration(built, sessionSections);

        // Session open keeps every Session, slash, header, and composer-referenced action.
        expect(Object.keys(narrow.hydrated.projection.actionsById).sort()).toEqual([
            'happier.triage/open-picker',
            'happier.triage/session-reply',
            'happier.triage/slash-summarize',
        ]);
        // Session open keeps Session, browserPanel, servicesPanel placements, header actions, and translations,
        // while excluding RN bundles & unrelated app pages.
        const uiKeys = Object.keys(narrow.hydrated.projection.familiesById.pluginUi?.entriesById ?? {}).sort();
        expect(uiKeys).toEqual([
            'sessionHeaderAction:happier.triage:header-sync',
            'surfacePlacement:happier.browser:browser-panel',
            'surfacePlacement:happier.db:services-db',
            'surfacePlacement:happier.scm.forge.github:session-ci',
            'translations:happier.triage',
        ]);
        // ConnectedAccounts are not pulled eagerly on Session open.
        expect(narrow.hydrated.projection.familiesById.connectedAccounts).toBeUndefined();
        // Dramatic reduction in wire bytes and RPC count vs whole-@session baseline.
        expect(narrow.wireBytes).toBeLessThan(baseline.wireBytes * 0.25);
        expect(narrow.rpcCount).toBeLessThan(baseline.rpcCount);

        // Mounting the GitHub pane later via mountedPluginUiSections adds GitHub's bundles & actions cleanly without losing Session entries.
        const mounted = await measureHydration(built, mountedPluginUiSections('happier.scm.forge.github'));
        const merged = mergeProjectionSections(
            {
                supported: true,
                projectionDigest: '9'.repeat(64),
                projection: mounted.hydrated.projection,
                deferredProjection: mounted.hydrated.deferredProjection,
            },
            {
                supported: true,
                projectionDigest: '9'.repeat(64),
                projection: narrow.hydrated.projection,
                deferredProjection: narrow.hydrated.deferredProjection,
            },
        );
        expect(merged.projection.actionsById['happier.triage/session-reply']).toBeDefined();
        expect(merged.projection.actionsById['happier.scm.forge.github/repo-op-0']).toBeDefined();
        expect(merged.projection.familiesById.pluginUi?.entriesById['reactNativeBundle:happier.scm.forge.github:bundle-0']).toBeDefined();
        expect(merged.projection.familiesById.pluginUi?.entriesById['sessionHeaderAction:happier.triage:header-sync']).toBeDefined();
    });

    it('narrows Inbox discovery to only sessionInbox Resources instead of hydrating the whole resourcesById catalogue', async () => {
        const built = buildRealisticSessionProjection();
        const baseline = await measureHydration(built, ['resourcesById']);
        const narrow = await measureHydration(built, SESSION_INBOX_RESOURCE_PROJECTION_SECTIONS);

        expect(Object.keys(narrow.hydrated.projection.resourcesById)).toEqual(['happier.triage/session-inbox']);
        expect(narrow.wireBytes).toBeLessThan(baseline.wireBytes * 0.5);
    });

    it('falls back transparently to @session / whole sections when an older daemon manifest omits narrow Session sections', async () => {
        const built = buildRealisticSessionProjection();
        const rawManifest = built.describe(['actionsById#@session', 'familiesById.pluginUi#@session', 'resourcesById']);
        const legacyManifest: DaemonProjectionDeferredSectionsResponse = {
            ...rawManifest,
            sessionActions: undefined,
            sessionPluginUi: undefined,
            sessionInboxResources: undefined,
        };
        const fallbackSession = await measureHydration(built, SESSION_PLUGIN_UI_SECTIONS, legacyManifest);
        expect(fallbackSession.hydrated.projection.actionsById['happier.triage/session-reply']).toBeDefined();
        expect(fallbackSession.hydrated.projection.familiesById.pluginUi?.entriesById['surfacePlacement:happier.scm.forge.github:session-ci']).toBeDefined();

        const fallbackInbox = await measureHydration(built, SESSION_INBOX_RESOURCE_PROJECTION_SECTIONS, legacyManifest);
        expect(fallbackInbox.hydrated.projection.resourcesById['happier.triage/session-inbox']).toBeDefined();
    });

    it('keeps non-sessionInbox Resources in projectionUnion when a selected Machine only answered sessionInboxResources', () => {
        const selectedOrigin = PluginMachineExecutionOriginV1Schema.parse({
            serverIdentityId: 'srv_test',
            sourceRef: {
                machineId: 'machine-selected',
                pluginId: 'happier.triage',
                sourceCustody: { kind: 'development', registeredRootId: 'root-selected' },
            },
        });
        const peerOrigin = PluginMachineExecutionOriginV1Schema.parse({
            serverIdentityId: 'srv_test',
            sourceRef: {
                machineId: 'machine-peer',
                pluginId: 'happier.triage',
                sourceCustody: { kind: 'development', registeredRootId: 'root-peer' },
            },
        });
        const fullProjection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({
            v: 2,
            generation: 1,
            installedPackagesById: {
                'happier.triage': {
                    id: 'happier.triage',
                    displayName: 'Triage',
                    enabled: true,
                    source: { kind: 'local', locator: '/p/triage' },
                    executionOrigin: peerOrigin,
                },
            },
            familiesById: {
                pluginUi: {
                    family: 'pluginUi',
                    entriesById: {
                        'translations:happier.triage': {
                            id: 'translations:happier.triage',
                            pluginId: 'happier.triage',
                            contributionKind: 'translations',
                            occurrenceId: 'triage:1',
                            locales: ['en'],
                            bundles: { en: { title: 'Triage' } },
                        },
                    },
                },
            },
            resourcesById: {
                'happier.triage/session-inbox': {
                    id: 'session-inbox',
                    pluginId: 'happier.triage',
                    occurrenceId: 'triage:1',
                    resourceKind: 'asset',
                    scope: 'session',
                    execution: { target: 'daemon' },
                    sessionInbox: { detailResourceId: 'session-inbox-detail' },
                },
                'happier.triage/non-inbox-asset': {
                    id: 'non-inbox-asset',
                    pluginId: 'happier.triage',
                    occurrenceId: 'triage:1',
                    resourceKind: 'asset',
                    scope: 'global',
                    execution: { target: 'daemon' },
                },
            },
        }));
        const inboxOnlyProjection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({
            v: 2,
            generation: 2,
            installedPackagesById: {
                'happier.triage': {
                    id: 'happier.triage',
                    displayName: 'Triage',
                    enabled: true,
                    source: { kind: 'local', locator: '/p/triage' },
                    executionOrigin: selectedOrigin,
                },
            },
            resourcesById: {},
        }));
        const union = createPluginUiProjectionUnionPublication();
        const published = union.publish([
            {
                machineId: 'machine-selected',
                serverId: 'server-1',
                serverIdentityId: 'srv_test',
                projection: inboxOnlyProjection,
                phase: 'establishing',
                interactionEnabled: false,
                currentPresentationSections: [DAEMON_PROJECTION_SESSION_INBOX_RESOURCES],
            },
            {
                machineId: 'machine-peer',
                serverId: 'server-1',
                serverIdentityId: 'srv_test',
                projection: fullProjection,
                phase: 'current',
                interactionEnabled: true,
            },
        ], new Map([['happier.triage', selectedOrigin]]));
        // Non-sessionInbox Resource from peer is preserved (not deleted by inbox-only answer on selected machine).
        expect(published.pluginUiProjection?.resourcesById['happier.triage/non-inbox-asset']).toBeDefined();
        // Retired sessionInbox Resource is settled absent because machine-selected answered sessionInboxResources.
        expect(published.pluginUiProjection?.resourcesById['happier.triage/session-inbox']).toBeUndefined();
    });

    it('excludes non-UI scopes:[session] actions and workItems-only plugins from sessionActions, sessionPluginUi, and sessionPluginIds', () => {
        const response = buildRealisticSessionProjectionResponse();
        const pad = 'w'.repeat(2_000);
        // Add a workItems-only plugin (like Jira/Linear) and non-UI session-scoped backend actions (like GitHub webhooks/tools).
        (response.projection.installedPackagesById as Record<string, unknown>)['happier.jira'] = {
            id: 'happier.jira', displayName: 'Jira', enabled: true, source: { kind: 'local', locator: '/p/jira' },
        };
        (response.projection.actionsById as Record<string, unknown>)['happier.jira/issue-sync'] = {
            id: 'issue-sync', pluginId: 'happier.jira', title: 'Sync Jira Issue', description: pad,
            occurrenceId: 'jira:1', scopes: ['session'], surfaces: ['agent_tool'], placementBindings: [],
            execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
        };
        (response.projection.actionsById as Record<string, unknown>)['happier.scm.forge.github/session-backend-only'] = {
            id: 'session-backend-only', pluginId: 'happier.scm.forge.github', title: 'Backend Only', description: pad,
            occurrenceId: 'gh:1', scopes: ['session'], surfaces: ['ui'], placementBindings: [],
            execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
        };
        (response.projection.familiesById.pluginUi!.entriesById as Record<string, unknown>)['translations:happier.jira'] = {
            id: 'translations:happier.jira', pluginId: 'happier.jira', contributionKind: 'translations',
            occurrenceId: 'jira:1', locales: ['en'], bundles: { en: { huge: pad } },
        };
        (response.projection.familiesById as Record<string, unknown>).workItems = {
            family: 'workItems',
            entriesById: {
                'happier.jira/issue': {
                    id: 'happier.jira/issue', pluginId: 'happier.jira', occurrenceId: 'jira:1',
                    definition: { id: 'issue', label: 'Jira Issue', listAction: { pluginId: 'happier.jira', localId: 'issue-sync' } },
                },
            },
        };
        const deferred = buildDeferredDaemonProjectionSections(response, { bindingOverlay: true });
        expect(deferred.manifest.sessionPluginIds).not.toContain('happier.jira');
        const readFull = (d: string) => {
            let out = ''; let off = 0;
            while (true) {
                const r = deferred.read(d, off, []);
                if (!r?.chunk) break;
                out += r.chunk;
                if (r.nextOffset == null) break;
                off = r.nextOffset;
            }
            return out;
        };
        const sessionActionsText = (() => {
            const idx = JSON.parse(readFull(deferred.manifest.sessionActions!));
            return (idx.parts ?? []).map((p: any) => typeof p === 'string' ? p : readFull(p.digest)).join('');
        })();
        expect(sessionActionsText).not.toContain('happier.jira/issue-sync');
        expect(sessionActionsText).not.toContain('happier.scm.forge.github/session-backend-only');
        expect(sessionActionsText).toContain('happier.triage/session-reply');
        expect(sessionActionsText).toContain('happier.triage/slash-summarize');
        expect(sessionActionsText).toContain('happier.triage/open-picker');
    });

    it('hydrates only the single Session agent slice and 0 providers on cold Session open, then merges full agents + providers when picker opens', async () => {
        const { sessionComposerProjectionSections } = await import('@/sync/domains/plugins/ui/projectionSections');
        const response = buildRealisticSessionProjectionResponse();
        const pad = 'a'.repeat(1_500);
        const agentsById: Record<string, unknown> = {};
        for (const [id, pluginId] of [
            ['codex', 'happier.agent.codex'],
            ['claude', 'happier.agent.claude'],
            ['cursor', 'happier.agent.cursor'],
            ['gemini', 'happier.agent.gemini'],
            ['opencode', 'happier.agent.opencode'],
        ] as const) {
            agentsById[id] = { id, title: `${id} ${pad}`, identity: { pluginId, localId: id } };
        }
        (response.projection as Record<string, unknown>).agentsById = agentsById;
        (response.projection.familiesById as Record<string, unknown>).providers = {
            family: 'providers',
            entriesById: {
                'happier.provider.cliproxyapi/cliproxyapi': {
                    id: 'happier.provider.cliproxyapi/cliproxyapi',
                    pluginId: 'happier.provider.cliproxyapi',
                    provenance: 'first_party',
                    sourceKind: 'bundled',
                },
            },
        };
        const deferred = buildDeferredDaemonProjectionSections(response, { bindingOverlay: true });
        const coldSections = sessionComposerProjectionSections('happier.agent.codex');
        expect(coldSections).toContain('agentsById#happier.agent.codex');
        expect(coldSections).not.toContain('agentsById');
        expect(coldSections).not.toContain('familiesById.providers');

        const manifest = deferred.describe(coldSections);
        const readCalls: string[] = [];
        const cold = await readDeferredProjection({
            manifest,
            sections: coldSections,
            held: new Map(),
            read: async (digest, offset, includeDigests) => {
                readCalls.push(digest);
                return deferred.read(digest, offset, includeDigests);
            },
        });
        expect(Object.keys(cold.projection.agentsById)).toEqual(['codex']);
        expect(Object.keys(cold.projection.familiesById.providers?.entriesById ?? {})).toEqual([]);

        // Picker opens -> demands full agents + providers and merges into the held projection cleanly.
        const pickerSections = sessionComposerProjectionSections('happier.agent.codex', {
            includeAllAgents: true,
            includeProviders: true,
        });
        const picker = await readDeferredProjection({
            manifest,
            sections: pickerSections,
            held: cold.sectionBodies,
            read: async (digest, offset, includeDigests) => deferred.read(digest, offset, includeDigests),
        });
        const merged = mergeProjectionSections(
            { supported: true, ...picker },
            { supported: true, ...cold },
        );
        expect(Object.keys(merged.projection.agentsById).sort()).toEqual(['claude', 'codex', 'cursor', 'gemini', 'opencode']);
        expect(merged.projection.familiesById.providers?.entriesById['happier.provider.cliproxyapi/cliproxyapi']).toBeDefined();
    });
});
