import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/workspaceActionFamily';

import {
    createWorkspaceActionAdapter,
    projectWorkspaceTabsList,
} from './workspaceActions';
import type { WorkspaceState } from './workspaceState';
import {
    hasConversationSearchScanFallback,
    type ConversationSearchResult,
} from '@/sync/domains/search/searchConversations';
import {
    buildSessionCapabilitiesChipSummary,
    buildSessionCapabilitiesModel,
    type SessionCapabilitiesViewInput,
} from '@/components/sessions/capabilities/sessionCapabilitiesModel';
import {
    describeScope,
    type ScopeRead,
} from '@/components/capabilities/scope/capabilityScopeModel';

function buildWorkspaceState(tabCount: number): WorkspaceState {
    const tabIds: string[] = [];
    const tabs: Record<string, WorkspaceState['tabs'][string]> = {};
    for (let i = 0; i < tabCount; i += 1) {
        const id = `tab-${i}`;
        tabIds.push(id);
        tabs[id] = {
            id,
            target: { kind: 'session', params: { id: `sess-${i}` } },
            pinned: false,
            preview: false,
        };
    }
    return {
        v: 1,
        tabs,
        groups: {
            g1: {
                id: 'g1',
                tabIds,
                activeTabId: tabIds[0]!,
                mru: [...tabIds],
            },
        },
        root: {
            id: 'g1',
            kind: 'leaf',
            leafKind: 'workspace-group',
            payload: { groupId: 'g1' },
        },
        focusedGroupId: 'g1',
        maximizedGroupId: null,
        fallbackTitlesByTabId: {},
        tabPairs: [],
        recentlyClosed: [],
    };
}

describe('W89-P7 session switch, search & capabilities hot-path cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('W4: workspaceActions parses action input once per execute and avoids JSON.stringify for tabAddressKey', () => {
        const state = buildWorkspaceState(150);
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let projected: ReturnType<typeof projectWorkspaceTabsList> | null = null;
        let stringifyCalls = 0;
        try {
            projected = projectWorkspaceTabsList(state, [], {
                serverId: 'srv-1',
                accountId: 'acc-1',
                layoutId: 'main',
            });
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
        }
        expect(projected).not.toBeNull();
        expect(projected!.tabs.length).toBe(150);
        expect(stringifyCalls).toBe(0);

        const safeParseSpy = vi.spyOn(WORKSPACE_ACTION_INPUT_SCHEMAS['workspace.tabs.activate'], 'safeParse');
        const activateTab = vi.fn();
        const adapter = createWorkspaceActionAdapter({
            getState: () => state,
            navigation: {
                activateTab,
                closeTab: vi.fn(),
                closeTabs: vi.fn(),
                dispatch: vi.fn(),
                openHref: vi.fn(() => true),
                reopenTab: vi.fn(() => true),
                resolveOpenTarget: vi.fn(() => null),
            } as unknown as Parameters<typeof createWorkspaceActionAdapter>[0]['navigation'],
            readCanvas: () => null,
            createId: () => 'id-1',
            owner: { serverId: 'srv-1', accountId: 'acc-1', layoutId: 'main' },
            panes: {
                listTabs: () => [],
                activateTab: vi.fn(),
                closeTab: vi.fn(async () => true),
                moveTab: vi.fn(async () => true),
            },
        });

        const outcome = adapter('workspace.tabs.activate', { tabId: 'tab-1' });
        expect(outcome).toEqual({ ok: true });
        expect(activateTab).toHaveBeenCalledWith('g1', 'tab-1');
        expect(safeParseSpy).toHaveBeenCalledTimes(1);
    });

    it('W5: hasConversationSearchScanFallback runs in O(M + S + F) instead of cubic O(M * S * F)', () => {
        const machineCount = 40;
        const sourcesPerMachine = 10;
        const machines = Array.from({ length: machineCount }, (_, i) => ({
            machineId: `m-${i}`,
            status: 'partial' as const,
            standardSearchEnabled: true,
        }));
        const sources = machines.flatMap((m) =>
            Array.from({ length: sourcesPerMachine }, (_, j) => ({
                machineId: m.machineId,
                agentId: `agent-${j}`,
                sourceKey: `src-${j}`,
                source: { kind: 'default' as const },
                contentSearch: true,
                indexReady: false,
            })),
        );
        let failureReads = 0;
        const failures = sources.map((s) => {
            const entry = {
                machineId: s.machineId,
                agentId: s.agentId,
                sourceKey: s.sourceKey,
                errorCode: 'agent_unavailable' as const,
                retryable: false,
            };
            const proxy = { ...entry };
            Object.defineProperty(proxy, 'machineId', {
                enumerable: true,
                get() {
                    failureReads += 1;
                    return entry.machineId;
                },
            });
            return proxy;
        });

        const result: ConversationSearchResult = { hits: [], machines, sources, failures };
        expect(hasConversationSearchScanFallback(result)).toBe(false);
        // Indexed lookup reads each failure once (~400), whereas nested .some() reads up to 400*400 = 160,000.
        expect(failureReads).toBeLessThanOrEqual(failures.length * 2);
    });

    it('W6: sessionCapabilitiesModel and capabilityScopeModel eliminate O(S*P), O(N*B*E), and O(M^2) scans', () => {
        const skillCount = 120;
        let planSkillIdReads = 0;
        const planItems = Array.from({ length: skillCount }, (_, i) => {
            const id = `other-skill-${i}`;
            const item = {
                skillId: id,
                state: 'masked_by_native' as const,
                reason: 'native_shadowed' as const,
            };
            Object.defineProperty(item, 'skillId', {
                enumerable: true,
                get() {
                    planSkillIdReads += 1;
                    return id;
                },
            });
            return item;
        });

        const view = {
            ok: true as const,
            skills: {
                items: Array.from({ length: skillCount }, (_, i) => ({
                    kind: 'skill' as const,
                    id: `skill-${i}`,
                    name: `Skill ${i}`,
                    title: `Skill ${i}`,
                    selected: true,
                    selectable: true,
                    reason: 'rule_on' as const,
                    source: 'library' as const,
                    sessionOverride: 'none' as const,
                    decidedBy: null,
                })),
                plan: { items: planItems },
            },
            mcp: { items: [] },
            applyTiming: {
                skills: { t: 'live' as const },
                mcp: { t: 'live' as const },
            },
            pendingApply: { skills: false, mcp: false },
        } as unknown as SessionCapabilitiesViewInput;

        const summary = buildSessionCapabilitiesChipSummary({
            view,
            state: 'ready',
            mcpStatus: () => [],
            skillStatus: () => [],
            rules: () => [],
            names: {
                machineName: (id) => id,
                projectName: (id) => id,
                agentName: (id) => id,
                agentNames: (ids) => [...ids],
                folderLabel: (machineId, root) => `${root} · ${machineId}`,
            },
            readOnly: false,
        });
        expect(summary.counts.skills).toBe(skillCount);
        expect(summary.attention).toBe(false);
        // Must index plan.items once (~120 reads), never scan plan.items per skill (14,400 reads).
        expect(planSkillIdReads).toBeLessThanOrEqual(skillCount * 2);

        // Verify buildSessionCapabilitiesModel avoids O(N*B*E) array.includes scans on nativeSkills.
        const nativeCount = 80;
        const selectionCount = 30;
        const excludeCount = 40;
        const excludeList = Array.from({ length: excludeCount }, (_, i) => `excluded-${i}`);
        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        let includesCalls = 0;
        try {
            buildSessionCapabilitiesModel({
                view,
                state: 'ready',
                selection: {
                    skills: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: excludeList },
                    mcp: { v: 1, forceIncludeServerIds: [], forceExcludeServerIds: [], managedServersEnabled: true },
                },
                bulk: {
                    selections: Array.from({ length: selectionCount }, () => ({
                        skills: { v: 1 as const, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: excludeList },
                        mcp: { v: 1 as const, forceIncludeServerIds: [], forceExcludeServerIds: [], managedServersEnabled: true },
                    })),
                },
                nativeSkills: {
                    items: Array.from({ length: nativeCount }, (_, i) => ({
                        name: `native-${i}`,
                        path: `/skills/native-${i}`,
                    })),
                    canDisable: true,
                    machineName: 'devbox',
                    agentName: 'agent',
                    applyTiming: { t: 'applied_now' },
                },
                mcpStatus: () => [],
                skillStatus: () => [],
                rules: () => [],
                names: {
                    machineName: (id) => id,
                    projectName: (id) => id,
                    agentName: (id) => id,
                    agentNames: (ids) => [...ids],
                    folderLabel: (machineId, root) => `${root} · ${machineId}`,
                },
                readOnly: false,
            });
            includesCalls = includesSpy.mock.calls.length;
        } finally {
            includesSpy.mockRestore();
        }
        expect(includesCalls).toBe(0);

        // Verify describeScope avoids O(M^2) read.general.find(...) per machine.
        const machineCount = 80;
        let generalReads = 0;
        const general = Array.from({ length: machineCount }, (_, i) => {
            const machineId = `m-${i}`;
            const cell = {
                machineId,
                agentId: null,
                enabled: i % 2 === 0,
                decidedBy: null,
            };
            Object.defineProperty(cell, 'machineId', {
                enumerable: true,
                get() {
                    generalReads += 1;
                    return machineId;
                },
            });
            return cell;
        });
        const scopeRead: ScopeRead = {
            on: false,
            general,
            agents: [],
            hasRuleHere: false,
        };
        const label = describeScope(scopeRead, { t: 'project', projectKey: 'proj-1' }, {
            machineName: (id) => id,
            projectName: (id) => id,
            agentName: (id) => id,
            agentNames: (ids) => [...ids],
            folderLabel: (machineId, root) => `${root} · ${machineId}`,
        });
        expect(label.length).toBeGreaterThan(0);
        expect(generalReads).toBeLessThanOrEqual(machineCount * 4);
    });
});
