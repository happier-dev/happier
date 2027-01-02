import { describe, expect, it, vi } from 'vitest';

import { buildDeferredDaemonProjectionSections, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { SESSION_PLUGIN_UI_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { readDeferredProjection } from '@/sync/ops/machineProjectionSections';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import { renderHook } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import {
    EMPTY_PLUGIN_BROWSER_PROJECTION,
    canUsePluginBrowserProjectionEntry,
    executePluginBrowserAction,
    normalizePluginBrowserProjection,
    resolvePluginBrowserProjectionState,
    selectPluginBrowserToolbarActions,
} from './actions';

const display = {
    title: 'Preview',
    addressLabel: 'https://preview.example.test/',
} as const;

const target = {
    kind: 'externalUrl',
    targetId: 'browserTarget:acme.preview:preview-target',
    url: 'https://preview.example.test/',
} as const;

async function withBrowserAccount(run: (context: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    serverId: string;
    execute: typeof executePluginBrowserAction;
}>) => Promise<void>): Promise<void> {
    vi.resetModules();
    const network = await installSessionOpsNetworkBoundary();
    const home = await network.addHome('https://browser-action.example.test', 'browser-action-account');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    // Borrow the actual credential owner through device custody, not the harness's
    // shortcut getter or a hand-authored lifecycle object.
    vi.mocked(TokenStorage.getCredentialsForServerUrl).mockRestore();
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, {
        token: createAccountTokenForTests('browser-action-account'),
    });
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const hook = await renderHook(() => useServerCredentialAccountScopeBinding(home.id));
    try {
        await vi.waitFor(() => expect(hook.getCurrent().binding?.scope.accountId).toBe('browser-action-account'));
        const accountLifetime = hook.getCurrent().binding;
        if (!accountLifetime) throw new Error('Browser Account authority was not admitted');
        const { executePluginBrowserAction: execute } = await import('./actions');
        await run({ accountLifetime, serverId: home.id, execute });
    } finally {
        await hook.unmount();
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        await network.dispose();
    }
}

function createProjection(): PluginProjectionV2 {
    return {
        v: 2,
        generation: 14,
        installedPackagesById: {},
        agentsById: {},
        actionsById: {
            'acme.preview/open-preview': {
                id: 'open-preview',
                pluginId: 'acme.preview',
                occurrenceId: 'occurrence-preview',
                title: 'Open preview',
                icon: 'open-outline',
                scopes: ['session'],
                surfaces: ['ui'],
                execution: { target: 'daemon' },
                placementBindings: ['detailsPanel'],
                priority: 0,
                dangerLevel: 'safe',
                available: true,
            },
        },
        resourcesById: {},
        settingsById: {},
        familiesById: {
            pluginBrowser: {
                family: 'pluginBrowser',
                entriesById: {
                    'browserTarget:acme.preview:preview-target': {
                        id: 'browserTarget:acme.preview:preview-target',
                        pluginId: 'acme.preview',
                        contributionKind: 'browserTarget',
                        contributionId: 'preview-target',
                        target,
                        display,
                        currentUrl: 'https://preview.example.test/',
                        launchMode: 'currentView',
                        profileMode: 'session',
                        availability: {
                            when: {
                                fact: 'host.feature',
                                operator: 'enabled',
                                value: 'browser.viewTargets',
                            },
                        },
                    },
                    'browserAction:acme.preview:open-preview': {
                        id: 'browserAction:acme.preview:open-preview',
                        pluginId: 'acme.preview',
                        contributionKind: 'browserAction',
                        contributionId: 'open-preview',
                        qualifiedActionId: 'acme.preview/open-preview',
                        targetId: 'browserTarget:acme.preview:preview-target',
                        placement: 'toolbar',
                        display: { title: 'Open preview', iconToken: 'open-outline' },
                        availability: {
                            when: {
                                fact: 'host.feature',
                                operator: 'enabled',
                                value: 'browser.viewTargets',
                            },
                        },
                    },
                    'unknown:acme.preview': {
                        id: 'unknown:acme.preview',
                        pluginId: 'acme.preview',
                        contributionKind: 'futureBrowserEntry',
                    },
                },
            },
        },
        diagnostics: [],
    };
}

describe('plugin browser projection normalization', () => {
    it('does not require a daemon machine or invoke the daemon for a client-target browser Action', async () => {
        const raw = createProjection();
        raw.actionsById['acme.preview/open-preview'] = {
            ...raw.actionsById['acme.preview/open-preview']!,
            execution: {
                target: 'client',
                client: {
                    artifactId: 'client-action-bundle',
                    exportName: 'execute',
                },
                platforms: ['web'],
            },
        };
        const model = normalizePluginBrowserProjection(raw);
        const action = model.actionsById['browserAction:acme.preview:open-preview'];
        const execute = vi.fn();

        await withBrowserAccount(async ({ accountLifetime, execute: executeAction }) => {
            // The Home has said what this Account holds, and nothing there carries the Action.
            const { ensureBundledPluginUiDeclarationsLoaded, replacePluginAccountAvailabilityProjection } = await import('../availability/projection');
            await ensureBundledPluginUiDeclarationsLoaded();
            replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope,
                snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [], inventoryComplete: true } });
            await expect(executeAction({
                action,
                machineId: null,
                accountLifetime,
                input: { targetId: action?.targetId },
                policyContext: {
                    profileMode: 'session',
                    isFeatureEnabled: () => true,
                },
                resolveContributedAction: createPluginUiProjectedActionResolver(raw.actionsById),
                execute,
            })).resolves.toEqual({
                ok: false,
                code: 'unavailable',
                reason: 'plugin_account_execution_unavailable',
                actionHandlerInvocation: 'notStarted',
            });
            expect(execute).not.toHaveBeenCalled();
        });
    });

    it('normalizes plugin browser targets and actions into stable lookup maps', () => {
        const raw = createProjection();
        const model = normalizePluginBrowserProjection(raw);

        expect(model.generation).toBe(14);
        expect(model.targetsById['browserTarget:acme.preview:preview-target']).toMatchObject({
            pluginId: 'acme.preview',
            contributionKind: 'browserTarget',
            target: { kind: 'externalUrl', url: 'https://preview.example.test/' },
            launchMode: 'currentView',
            profileMode: 'session',
        });
        expect(model.actionsById['browserAction:acme.preview:open-preview']).toMatchObject({
            pluginId: 'acme.preview',
            contributionKind: 'browserAction',
            qualifiedActionId: 'acme.preview/open-preview',
            placement: 'toolbar',
            availability: {
                when: {
                    fact: 'host.feature',
                    operator: 'enabled',
                    value: 'browser.viewTargets',
                },
            },
        });
        expect(model.unknownEntriesById['unknown:acme.preview']).toMatchObject({
            contributionKind: 'futureBrowserEntry',
        });
    });

    it('rejects mismatched, undeclared, and dangling browser projection identities', () => {
        const projection = createProjection();
        const family = projection.familiesById.pluginBrowser!;
        const validTarget = family.entriesById['browserTarget:acme.preview:preview-target']!;
        const validAction = family.entriesById['browserAction:acme.preview:open-preview']!;
        const malformed = {
            ...projection,
            familiesById: {
                ...projection.familiesById,
                pluginBrowser: {
                    ...family,
                    entriesById: {
                        ...family.entriesById,
                        'browserTarget:acme.preview:mismatched-target': {
                            ...validTarget,
                            id: 'browserTarget:acme.preview:mismatched-target',
                            contributionId: 'different-target',
                            target: {
                                ...target,
                                targetId: 'browserTarget:acme.preview:mismatched-target',
                            },
                        },
                        'browserAction:acme.preview:undeclared-action': {
                            ...validAction,
                            id: 'browserAction:acme.preview:undeclared-action',
                            contributionId: 'undeclared-action',
                            qualifiedActionId: 'acme.preview/not-declared',
                        },
                        'browserAction:acme.preview:dangling-target': {
                            ...validAction,
                            id: 'browserAction:acme.preview:dangling-target',
                            contributionId: 'dangling-target',
                            targetId: 'browserTarget:acme.preview:not-declared',
                        },
                        'browserAction:acme.preview:wire-alias': {
                            ...validAction,
                            display: { title: 'Aliased spoof' },
                        },
                    },
                },
            },
        } satisfies PluginProjectionV2;

        const model = normalizePluginBrowserProjection(malformed);

        expect(Object.keys(model.targetsById)).toEqual([
            'browserTarget:acme.preview:preview-target',
        ]);
        expect(Object.keys(model.actionsById)).toEqual([
            'browserAction:acme.preview:open-preview',
        ]);
        expect(model.actionsById['browserAction:acme.preview:open-preview']?.display.title)
            .toBe('Open preview');
        expect(model.unknownEntriesById).toMatchObject({
            'browserTarget:acme.preview:mismatched-target': {
                contributionKind: 'browserTarget',
            },
            'browserAction:acme.preview:undeclared-action': {
                contributionKind: 'browserAction',
            },
            'browserAction:acme.preview:dangling-target': {
                contributionKind: 'browserAction',
            },
            'browserAction:acme.preview:open-preview': {
                contributionKind: 'browserAction',
                display: { title: 'Aliased spoof' },
            },
        });
    });

    it('keeps the previous model while a projection refresh is unresolved', () => {
        const previous = normalizePluginBrowserProjection(createProjection());

        expect(resolvePluginBrowserProjectionState(previous, null)).toBe(previous);
    });

    it('fails closed for browser entries with unevaluated policy fields', () => {
        const model = normalizePluginBrowserProjection(createProjection());

        expect(canUsePluginBrowserProjectionEntry(model.targetsById['browserTarget:acme.preview:preview-target'])).toBe(false);
        expect(canUsePluginBrowserProjectionEntry(model.actionsById['browserAction:acme.preview:open-preview'])).toBe(false);
        expect(canUsePluginBrowserProjectionEntry(model.actionsById['browserAction:acme.preview:missing'])).toBe(false);
        expect(canUsePluginBrowserProjectionEntry({
            id: 'browserAction:acme.preview:plain',
            pluginId: 'acme.preview',
            contributionKind: 'browserAction',
            contributionId: 'plain',
            qualifiedActionId: 'acme.preview/plain',
            targetId: 'browserTarget:acme.preview:preview-target',
            placement: 'toolbar',
            display: { title: 'Plain' },
        })).toBe(true);
        expect(canUsePluginBrowserProjectionEntry({
            id: 'browserAction:acme.preview:read-only',
            pluginId: 'acme.preview',
            contributionKind: 'browserAction',
            contributionId: 'read-only',
            qualifiedActionId: 'acme.preview/read-only',
            targetId: 'browserTarget:acme.preview:preview-target',
            placement: 'toolbar',
            display: { title: 'Read only' },
            availability: {
                disabledWhen: { fact: 'host.feature', operator: 'enabled', value: 'preview.readOnly' },
                disabledReason: 'Preview is read-only',
            },
        }, {
            isFeatureEnabled: (id) => id === 'preview.readOnly',
        })).toBe(false);
    });

    it('hydrates a cold Session Browser and executes its cross-plugin global Action', async () => {
        const full = createProjection();
        const original = full.actionsById['acme.preview/open-preview']!;
        const control = full.familiesById.pluginBrowser!.entriesById['browserAction:acme.preview:open-preview']!;
        control.qualifiedActionId = 'acme.tools/open-preview';
        const actions = {
            'acme.session/open-preview': { ...original, pluginId: 'acme.session' },
            'acme.preview/open-preview': { ...original, scopes: ['global'] },
            'acme.tools/open-preview': { ...original, pluginId: 'acme.tools', scopes: ['global'] },
            ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => {
                const pluginId = `fixture.unrelated-${index}`;
                return [`${pluginId}/open-preview`, { ...original, pluginId, scopes: ['global'] }];
            })),
        } satisfies PluginProjectionV2['actionsById'];
        const hydrate = async (projection: PluginProjectionV2) => {
            const built = buildDeferredDaemonProjectionSections({ protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection });
            return (await readDeferredProjection({
                manifest: built.describe(SESSION_PLUGIN_UI_SECTIONS),
                sections: SESSION_PLUGIN_UI_SECTIONS,
                held: new Map(),
                read: async (digest, offset, peers) => built.read(digest, offset, peers),
            })).projection;
        };

        const withoutBrowser = await hydrate({ ...full, actionsById: actions, familiesById: {} });
        expect(Object.keys(withoutBrowser.actionsById)).toEqual(['acme.session/open-preview']);
        const raw = await hydrate({ ...full, actionsById: actions });
        const [action] = selectPluginBrowserToolbarActions({
            projection: normalizePluginBrowserProjection(raw),
            targetId: target.targetId,
            policyContext: { profileMode: 'session', isFeatureEnabled: () => true },
        });
        expect(action?.qualifiedActionId).toBe('acme.tools/open-preview');
        if (!action) throw new Error('The Session Browser control is missing');
        // Narrow sessionActions keeps session-scoped Actions and Actions referenced by Session/Browser controls
        // (including cross-plugin global Actions like acme.tools/open-preview), not unreferenced global Actions.
        expect(Object.keys(raw.actionsById).sort()).toEqual([
            'acme.session/open-preview', 'acme.tools/open-preview',
        ]);
        const execute = vi.fn(async () => ({ supported: true as const, result: { ok: true as const, result: null } }));

        await withBrowserAccount(async ({ accountLifetime, serverId, execute: executeAction }) => {
            await expect(executeAction({
                action,
                machineId: 'machine-1',
                serverId,
                accountLifetime,
                sessionId: 'session-1',
                input: {
                    browserSessionId: 'browser-session-1',
                    viewId: 'view-1',
                    targetId: action.targetId,
                },
                policyContext: {
                    profileMode: 'session',
                    isFeatureEnabled: () => true,
                },
                resolveContributedAction: createPluginUiProjectedActionResolver(raw.actionsById),
                execute,
            })).resolves.toEqual({ ok: true, result: null });

            expect(execute).toHaveBeenCalledWith('machine-1', {
                serverId,
                accountLifetime,
                isCurrent: expect.any(Function),
                expectedContributorOccurrenceId: 'occurrence-preview',
                qualifiedActionId: 'acme.tools/open-preview',
                requestId: expect.any(String),
                input: {
                    browserSessionId: 'browser-session-1',
                    viewId: 'view-1',
                    targetId: 'browserTarget:acme.preview:preview-target',
                },
                sessionId: 'session-1',
                executionSurface: 'ui',
            });
        });
    });

    it('selects only toolbar actions bound to the active browser target', () => {
        const model = normalizePluginBrowserProjection(createProjection());

        expect(selectPluginBrowserToolbarActions({
            projection: model,
            targetId: 'browserTarget:acme.preview:preview-target',
            policyContext: {
                profileMode: 'session',
                isFeatureEnabled: () => true,
            },
        }).map((action) => action.qualifiedActionId)).toEqual(['acme.preview/open-preview']);
        expect(selectPluginBrowserToolbarActions({
            projection: model,
            targetId: 'browserTarget:acme.preview:other-target',
        })).toEqual([]);
    });
});
