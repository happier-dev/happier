import * as fs from 'node:fs';
import * as path from 'node:path';
import * as React from 'react';
import * as ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCES_DIR = path.resolve(__dirname, '../../..');

function resolveUiModule(fromFile: string, spec: string, platform: 'web' | 'native'): string | null {
    if (!spec.startsWith('.') && !spec.startsWith('@/')) return null;
    const base = spec.startsWith('@/')
        ? path.join(SOURCES_DIR, spec.slice(2))
        : path.resolve(path.dirname(fromFile), spec);
    const exts = platform === 'web'
        ? ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json']
        : ['.ios.tsx', '.ios.ts', '.native.tsx', '.native.ts', '.native.js', '.tsx', '.ts', '.jsx', '.js', '.json'];
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const ext of exts) {
        if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
    }
    for (const ext of exts) {
        const idx = path.join(base, 'index' + ext);
        if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return idx;
    }
    return null;
}

const staticImportCache = new Map<string, readonly string[]>();

function getStaticValueImports(file: string): readonly string[] {
    const cached = staticImportCache.get(file);
    if (cached) return cached;
    if (file.endsWith('.json')) {
        staticImportCache.set(file, []);
        return [];
    }
    const code = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx')
        ? ts.ScriptKind.TSX
        : file.endsWith('.jsx')
            ? ts.ScriptKind.JSX
            : file.endsWith('.js')
                ? ts.ScriptKind.JS
                : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, kind);
    const specs = new Set<string>();
    for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
            const clause = stmt.importClause;
            if (!clause) {
                specs.add(stmt.moduleSpecifier.text);
                continue;
            }
            if (clause.isTypeOnly) continue;
            let hasValue = Boolean(clause.name);
            if (!hasValue && clause.namedBindings) {
                if (ts.isNamespaceImport(clause.namedBindings)) {
                    hasValue = true;
                } else if (ts.isNamedImports(clause.namedBindings)) {
                    hasValue = clause.namedBindings.elements.some((el) => !el.isTypeOnly);
                }
            }
            if (hasValue) specs.add(stmt.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
            if (stmt.isTypeOnly) continue;
            if (
                !stmt.exportClause
                || ts.isNamespaceExport(stmt.exportClause)
                || (ts.isNamedExports(stmt.exportClause) && stmt.exportClause.elements.some((el) => !el.isTypeOnly))
            ) {
                specs.add(stmt.moduleSpecifier.text);
            }
        }
    }
    const result = [...specs];
    staticImportCache.set(file, result);
    return result;
}

function collectStaticReachable(entryRel: string, platform: 'web' | 'native'): Set<string> {
    const entry = path.join(SOURCES_DIR, entryRel);
    const visited = new Set<string>([entry]);
    const queue: string[] = [entry];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const spec of getStaticValueImports(cur)) {
            const target = resolveUiModule(cur, spec, platform);
            if (target && !visited.has(target)) {
                visited.add(target);
                queue.push(target);
            }
        }
    }
    return visited;
}

const lazySpies = vi.hoisted(() => ({
    homeHubModuleLoads: 0,
    homeHubRenders: 0,
    usagePopoverRenders: 0,
    inboxPopoverModuleLoads: 0,
    inboxPopoverRenders: 0,
    sessionsListMounts: 0,
    sessionsListUnmounts: 0,
    sessionsListRenders: 0,
    paneState: {
        summary: { sessionsReady: true, sessionCount: 1 },
        visibleSessionListIndex: [{ type: 'session', key: 's1', sessionId: 's1', serverId: 'home-a' }] as unknown[],
        hasHiddenInactiveSessions: false,
        folderFeatureEnabledServerIds: [] as string[],
        showLoading: false,
        showEmptyState: false,
    },
    gettingStartedKind: 'create_session' as string,
    phoneTabShell: false,
    filterController: {
        get displayFilters() { return this.filters; },
        filters: {
            show: ['mine'],
            scope: 'my_work',
            attention: 'any',
            homeServerIds: ['home-a'],
            audiences: { include: [], exclude: [] },
            tagIds: { include: [], exclude: [] },
            source: 'all',
            searchQuery: '',
        },
        queryEnabled: true,
        queryHomes: [{ serverId: 'home-a', queryKey: 'query-a', query: {} }],
        pagingHomes: [{ serverId: 'home-a', queryKey: 'query-a', query: {} }],
        sourceAvailable: true,
        spacesReady: true,
        viewContext: { kind: 'global' },
        corpusStorage: 'active',
        retentionScopeKey: 'global:home-a',
    },
}));

installSessionShellCommonModuleMocks({
    storage: async () => ({
        useActiveServerAccountScope: () => null,
    }),
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ View: 'View' });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({ styleSheet: { hairlineWidth: 1 } });
    },
});

vi.mock('@/components/hub/HomeHub', () => {
    lazySpies.homeHubModuleLoads += 1;
    return {
        HomeHub: () => {
            lazySpies.homeHubRenders += 1;
            return React.createElement('HomeHubSpy', { testID: 'lazy-home-hub-spy' });
        },
    };
});

vi.mock('@/components/hub/HomeHubLoading', () => ({
    HomeHubLoading: (props: { testID: string }) => React.createElement('HomeHubLoadingSpy', props),
}));

vi.mock('@/components/navigation/shell/sidebarFooter/SidebarUsagePopoverContent', () => ({
    SidebarUsagePopoverContent: () => {
        lazySpies.usagePopoverRenders += 1;
        return React.createElement('SidebarUsagePopoverContentSpy', { testID: 'lazy-usage-popover-spy' });
    },
}));

vi.mock('@/components/inbox/InboxPopover', () => {
    lazySpies.inboxPopoverModuleLoads += 1;
    return {
        InboxPopoverContent: () => {
            lazySpies.inboxPopoverRenders += 1;
            return React.createElement('InboxPopoverContentSpy', { testID: 'lazy-inbox-popover-spy' });
        },
    };
});

vi.mock('./useSessionListPaneProjection', () => ({
    useSessionListPaneProjection: () => lazySpies.paneState,
}));

vi.mock('./search/useSessionListViewFilterController', () => ({
    useSessionListViewFilterController: () => lazySpies.filterController,
}));

vi.mock('@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel', () => ({
    useSessionGettingStartedGuidanceBaseModel: () => ({
        kind: lazySpies.gettingStartedKind,
        targetLabel: 'server-1',
        serverUrl: 'http://example.test',
        serverName: 'server-1',
        showServerSetup: false,
    }),
}));

vi.mock('@/components/navigation/shell/phoneTabNavRow', () => ({
    PhoneTabNavRowLine: (props: Record<string, unknown>) => React.createElement('PhoneTabNavRowLine', props),
    usePhoneTabNavRow: () => (lazySpies.phoneTabShell ? { mode: 'phone' } : null),
}));

vi.mock('@/components/sessions/keepOrLetGo/leavingSessionsView', () => ({
    LeavingSessionsProvider: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/sessions/keepOrLetGo/LeavingFoot', () => ({
    LeavingFoot: () => null,
}));

vi.mock('@/components/sessions/shell/SessionsList', () => ({
    SessionsListViewWithFilterController: (props: { firstRunBody?: React.ReactNode; emptyBody?: React.ReactNode }) => {
        lazySpies.sessionsListRenders += 1;
        React.useEffect(() => {
            lazySpies.sessionsListMounts += 1;
            return () => { lazySpies.sessionsListUnmounts += 1; };
        }, []);
        return React.createElement('SessionsListViewWithFilterController', { testID: 'sessions-list-spy' }, props.firstRunBody ?? props.emptyBody ?? null);
    },
}));

vi.mock('@/components/sessions/shell/SessionsListEmptyState', () => ({
    SessionsListEmptyState: () => React.createElement('SessionsListEmptyState'),
}));
vi.mock('@/components/sessions/shell/ExternalSessionsEmptyState', () => ({
    ExternalSessionsEmptyState: () => React.createElement('ExternalSessionsEmptyState'),
}));
vi.mock('@/components/sessions/guidance/SessionGettingStartedGuidance', () => ({
    SessionGettingStartedGuidance: () => React.createElement('SessionGettingStartedGuidance'),
}));
vi.mock('@/components/navigation/connectionStatus/HomeReachabilityGate', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/navigation/connectionStatus/HomeReachabilityGate')>()),
    HomeReachabilityGate: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/navigation/shell/appRail/AppRailAccount', () => ({
    AppRailAccount: () => React.createElement('AppRailAccountStub'),
}));
vi.mock('@/components/navigation/shell/appRail/AppRailMachines', () => ({
    AppRailMachines: () => React.createElement('AppRailMachinesStub'),
}));
vi.mock('@/components/navigation/shell/appRail/AppRailBots', () => ({
    AppRailBotMenuIcon: () => null,
    AppRailBotPin: () => null,
    AppRailBots: () => React.createElement('AppRailBotsStub'),
    useAppRailBotHomes: () => [],
}));
vi.mock('@/components/navigation/shell/appRail/AppRailArrivals', () => ({
    AppRailArrivals: () => null,
    useAppRailArrivals: () => new Set<string>(),
}));
vi.mock('@/components/navigation/shell/appRail/AppRailPeek', () => ({
    AppRailPeek: ({ children }: { children: (peeks: boolean) => React.ReactNode }) => children(false),
}));
vi.mock('@/components/navigation/shell/appRail/useConnectedAccountsNeedingSignInCount', () => ({
    useConnectedAccountsNeedingSignInCount: () => 0,
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));
vi.mock('@/hooks/inbox/useInboxSummary', () => ({
    useSharedInboxSummary: () => ({ ready: true, unreadCount: 0, attentionCount: 0, totalCount: 0 }),
    InboxSummaryProvider: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/updates/useUpdatesSummary', () => ({
    useSharedUpdatesSummary: () => ({ status: 'idle', available: [], checking: false }),
}));
vi.mock('@/components/updates/UpdatesPopoverButton', () => ({
    describeUpdatesEntry: () => null,
    UpdatesPopoverButton: () => null,
}));
vi.mock('@/components/sessions/shell/useSessionListRailOrganizationAction', () => ({
    useSessionListRailOrganizationAction: () => undefined,
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBindings: () => new Map(),
}));
vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({ binding: null, execute: vi.fn() }),
}));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 600,
        maxWidth: 400,
        placement: 'bottom',
    }),
);

// Collect modules at top-level before per-test timers run.
const { SessionsListPaneContent } = await import('./SessionsListPaneContent');
const { AppRailSurface } = await import('@/components/navigation/shell/appRail/AppRail');
const { buildAppRailEntries, buildAppRailPlacementItems } = await import('@/components/navigation/shell/appRail/appRailModel');
const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { readSessionDisplayTitleField } = await import('@/sync/state/selectors');
const { prepareUserTextMessageBody, readableMessageText, stripLegacyAttachmentsBlock } = await import('@/components/sessions/transcript/messageDisplayText');

describe('W44-C storageStore cycle break & lazy leaf boundaries (P03 #5)', () => {
    beforeEach(() => {
        lazySpies.homeHubRenders = 0;
        lazySpies.usagePopoverRenders = 0;
        lazySpies.inboxPopoverRenders = 0;
        lazySpies.sessionsListMounts = 0;
        lazySpies.sessionsListUnmounts = 0;
        lazySpies.sessionsListRenders = 0;
        lazySpies.gettingStartedKind = 'create_session';
        lazySpies.phoneTabShell = false;
        lazySpies.paneState = {
            summary: { sessionsReady: true, sessionCount: 1 },
            visibleSessionListIndex: [{ type: 'session', key: 's1', sessionId: 's1', serverId: 'home-a' }],
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
        };
    });

    afterEach(() => {
        standardCleanup();
    });

    it('breaks the storageStore -> messageDisplayText presentation cycle on both Web and Native', () => {
        const messageDisplayText = path.join(SOURCES_DIR, 'components/sessions/transcript/messageDisplayText.ts');
        const teamCredentialDenial = path.join(SOURCES_DIR, 'components/sessions/presentation/sessionTeamCredentialDenialPresentation.ts');

        for (const platform of ['web', 'native'] as const) {
            const storeGraph = collectStaticReachable('sync/domains/state/storageStore.ts', platform);
            const selectorsGraph = collectStaticReachable('sync/state/selectors.ts', platform);

            expect(storeGraph.has(messageDisplayText)).toBe(false);
            expect(storeGraph.has(teamCredentialDenial)).toBe(false);
            expect(storeGraph.size).toBeLessThan(1200);
            expect(selectorsGraph.size).toBeLessThan(600);
        }
    });

    it('removes static HomeHub, SidebarUsagePopoverContent, and InboxPopover imports and web reachability from SessionsListPaneContent and AppRail', () => {
        const slpcImports = getStaticValueImports(path.join(SOURCES_DIR, 'components/sessions/shell/SessionsListPaneContent.tsx'));
        const appRailImports = getStaticValueImports(path.join(SOURCES_DIR, 'components/navigation/shell/appRail/AppRail.tsx'));

        expect(slpcImports.some((spec) => spec.includes('HomeHub') && !spec.includes('HomeHubLoading'))).toBe(false);
        expect(appRailImports.some((spec) => spec.includes('SidebarUsagePopoverContent'))).toBe(false);
        expect(appRailImports.some((spec) => spec.includes('InboxPopover'))).toBe(false);

        const slpcWeb = collectStaticReachable('components/sessions/shell/SessionsListPaneContent.tsx', 'web');
        const appRailWeb = collectStaticReachable('components/navigation/shell/appRail/AppRail.tsx', 'web');
        expect(slpcWeb.has(path.join(SOURCES_DIR, 'components/hub/HomeHub.tsx'))).toBe(false);
        expect(appRailWeb.has(path.join(SOURCES_DIR, 'components/navigation/shell/sidebarFooter/SidebarUsagePopoverContent.tsx'))).toBe(false);
        expect(appRailWeb.has(path.join(SOURCES_DIR, 'components/inbox/InboxPopover.tsx'))).toBe(false);
    });

    it('keeps user-text title and transcript body preprocessing identical through the canonical user-text owner', () => {
        const attachmentMsg = {
            id: 'u1',
            kind: 'user-text' as const,
            localId: null,
            createdAt: 1,
            text: 'Fix the parser\n\nAttachments:\n[attachments]\nfoo.txt\n[/attachments]',
            meta: {
                happier: {
                    kind: 'attachments.v1',
                    payload: {
                        attachments: [{ name: 'foo.txt', path: 'foo.txt', sizeBytes: 12 }],
                    },
                },
            },
        };
        expect(stripLegacyAttachmentsBlock(attachmentMsg.text)).toBe('Fix the parser');
        expect(prepareUserTextMessageBody(attachmentMsg, { ownerAccountId: undefined }).text).toBe('Fix the parser');
        expect(readSessionDisplayTitleField({ metadata: { path: '/repo' } }, { messages: [attachmentMsg] }).value)
            .toBe('Fix the parser');
        expect(readableMessageText('Check [a.ts](happier-ref:file:src/a.ts)')).toBe('Check a.ts');
    });

    it('never loads or renders HomeHub for populated session lists and keeps the list mounted behind pushed sessions', async () => {
        const screen = await renderScreen(
            <SessionsListPaneContent
                fallbackGuidanceVariant="sidebar"
                pathname="/"
                sessionListSurfaceDataActive
            />,
        );

        // Populated session list: 0 HomeHub module loads and 0 renders.
        expect(lazySpies.homeHubModuleLoads).toBe(0);
        expect(lazySpies.homeHubRenders).toBe(0);
        expect(lazySpies.sessionsListMounts).toBe(1);
        expect(lazySpies.sessionsListUnmounts).toBe(0);

        // Push session & swipe back: list MUST stay mounted (0 unmounts) and HomeHub stays unloaded.
        const rendersBeforePush = lazySpies.sessionsListRenders;
        await screen.update(
            <SessionsListPaneContent
                fallbackGuidanceVariant="sidebar"
                pathname="/"
                sessionListSurfaceDataActive={false}
            />,
        );
        await screen.update(
            <SessionsListPaneContent
                fallbackGuidanceVariant="sidebar"
                pathname="/"
                sessionListSurfaceDataActive
            />,
        );
        expect(lazySpies.sessionsListMounts).toBe(1);
        expect(lazySpies.sessionsListUnmounts).toBe(0);
        expect(lazySpies.homeHubModuleLoads).toBe(0);
        expect(lazySpies.homeHubRenders).toBe(0);
        expect(lazySpies.sessionsListRenders - rendersBeforePush).toBeLessThanOrEqual(2);

        // Empty phone tab shell with connect_machine: loads HomeHub on demand and renders it.
        await screen.unmount();
        lazySpies.phoneTabShell = true;
        lazySpies.gettingStartedKind = 'connect_machine';
        lazySpies.paneState = {
            ...lazySpies.paneState,
            summary: { sessionsReady: true, sessionCount: 0 },
            visibleSessionListIndex: [],
            showEmptyState: true,
        };
        await renderScreen(
            <SessionsListPaneContent
                fallbackGuidanceVariant="phone"
                pathname="/"
                sessionListSurfaceDataActive
            />,
        );
        await vi.waitFor(() => {
            expect(lazySpies.homeHubModuleLoads).toBe(1);
            expect(lazySpies.homeHubRenders).toBeGreaterThanOrEqual(1);
        });
    });

    it('never loads InboxPopover or renders Usage/Inbox popovers while rail popovers stay closed', async () => {
        const allEntries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, inbox: true, workflows: true, friends: true },
            pages: [],
        }));
        const pinned = {
            orderedIds: [],
            placements: Object.fromEntries(buildAppRailPlacementItems(allEntries, false).map((item) => [item.id, 'pinned' as const])),
        };

        await renderScreen(
            <AppRailSurface
                entries={allEntries}
                activeId="sessions"
                onOpen={() => {}}
                preferences={pinned}
            />,
        );

        expect(lazySpies.usagePopoverRenders).toBe(0);
        expect(lazySpies.inboxPopoverModuleLoads).toBe(0);
        expect(lazySpies.inboxPopoverRenders).toBe(0);
    });
});
