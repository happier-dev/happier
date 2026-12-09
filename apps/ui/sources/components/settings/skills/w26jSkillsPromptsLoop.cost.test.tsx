import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SkillListItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { ReachMachine } from '@/sync/domains/capabilities/reach/useReachProjection';
import * as reachProjection from '@/sync/domains/capabilities/reach/useReachProjection';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

const useSkillsLibrarySpy = vi.hoisted(() => vi.fn());
vi.mock('@/sync/domains/skills/useSkillsLibrary', async () => {
    const actual = await vi.importActual<typeof import('@/sync/domains/skills/useSkillsLibrary')>('@/sync/domains/skills/useSkillsLibrary');
    return {
        ...actual,
        useSkillsLibrary: (...args: Parameters<typeof actual.useSkillsLibrary>) => {
            useSkillsLibrarySpy(...args);
            return {
                scope: { serverId: 'srv-1', accountId: 'acc-1' },
                status: 'ready' as const,
                items: [],
                itemCount: 0,
                unavailableItems: [],
                stale: false,
                errorCode: null,
                usageObservedSince: null,
                retry: vi.fn(),
            };
        },
    };
});

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        execute: vi.fn(async () => ({ ok: false, errorCode: 'not_found' })),
        ready: false,
        isCurrent: () => true,
        binding: null,
    }),
}));

vi.mock('@/sync/store/usePromptLibraryCatalog', async () => {
    const actual = await vi.importActual<typeof import('@/sync/store/usePromptLibraryCatalog')>('@/sync/store/usePromptLibraryCatalog');
    return {
        ...actual,
        usePromptLibraryCatalogValue: vi.fn((key: string, requestedScope?: unknown) => ({
            key,
            requestedScope,
            status: 'ready' as const,
            stale: false,
            revision: 1,
            value: key === 'invocations' ? { v: 1, entries: [{ id: 'tpl-1', title: 'Review', token: '/review' }] } : { v: 1, folders: [] },
        })),
    };
});

const { buildSkillsReach } = await import('./skillsCollectionModel');
const { useSkillDetail } = await import('./detail/useSkillDetail');
const { usePromptCollection } = await import('../prompts/collection/PromptCollectionList');
const { usePromptLibraryCatalogValue } = await import('@/sync/store/usePromptLibraryCatalog');

function makeMachine(index: number): ReachMachine {
    return {
        machineId: `m-${index}`,
        platform: 'posix',
        os: 'linux',
        arch: 'x64',
        agentIds: ['claude', 'codex', 'opencode'],
        name: `Machine ${index}`,
        online: true,
        offline: false,
        lastSeenAt: null,
    };
}

function makeSkillItem(index: number): SkillListItemV1 {
    return {
        skillId: `skill-${index}`,
        name: `skill-${index}`,
        description: `Description ${index}`,
        revision: '1:1',
        folderId: null,
        provenance: { kind: 'local' },
        trust: 'trusted',
        cost: { bodyTokens: 100, files: 1, totalBytes: 256 },
        rules: [{ id: `rule-${index}`, skillId: `skill-${index}`, target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 }],
        migratedFromContext: false,
    } as unknown as SkillListItemV1;
}

describe('W26-J UI Skills & Prompt Library cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.clearAllMocks();
    });

    it('calls projectReachOnMachines once per skill across M machines in buildSkillsReach (O(S) instead of O(M*S))', () => {
        const machines = Array.from({ length: 10 }, (_, i) => makeMachine(i));
        const items = Array.from({ length: 20 }, (_, i) => makeSkillItem(i));
        const spy = vi.spyOn(reachProjection, 'projectReachOnMachines');

        const reach = buildSkillsReach(items, machines);
        expect(reach.machines).toHaveLength(10);
        expect(reach.reachingCount).toBe(20);
        // Old code called projectReachOnMachines M * S = 200 times.
        // Optimized code calls it once per skill = 20 times (10x reduction).
        expect(spy).toHaveBeenCalledTimes(items.length);
    });

    it('scopes useSkillDetail library subscription to the single open skillId instead of the full library', async () => {
        const hook = await renderHook(() => useSkillDetail('skill-42'));
        expect(useSkillsLibrarySpy).toHaveBeenCalled();
        const lastCall = useSkillsLibrarySpy.mock.calls.at(-1)!;
        expect(lastCall[1]).toMatchObject({ enabled: true, skillIds: ['skill-42'] });
        await hook.unmount();

        useSkillsLibrarySpy.mockClear();
        const nullHook = await renderHook(() => useSkillDetail(null));
        const nullCall = useSkillsLibrarySpy.mock.calls.at(-1)!;
        expect(nullCall[1]).toMatchObject({ enabled: false });
        await nullHook.unmount();
    });

    it('isolates usePromptCollection subscriptions so template views ignore prompt artifact updates and doc views ignore invocations', async () => {
        const catalogSpy = vi.mocked(usePromptLibraryCatalogValue);
        let templateRenders = 0;
        const templateHook = await renderHook(() => {
            templateRenders += 1;
            return usePromptCollection('template', '');
        });
        expect(templateHook.getCurrent().total).toBe(1);
        // For template kind, folders catalog must be disabled (null scope).
        const foldersCalls = catalogSpy.mock.calls.filter(([key]) => key === 'folders');
        expect(foldersCalls.at(-1)?.[1]).toBeNull();

        const rendersBeforeArtifactMutation = templateRenders;
        const prev = storage.getState().artifactPromptLibraryArtifacts;
        storage.setState({
            artifactPromptLibraryArtifacts: {
                ...prev,
                'doc-new': {
                    id: 'doc-new',
                    title: 'New Prompt',
                    header: { v: 1, kind: 'prompt_doc.v2', title: 'New Prompt' },
                    rawHeader: { v: 1, kind: 'prompt_doc.v2', title: 'New Prompt' },
                    headerVersion: 1,
                    bodyVersion: 1,
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    isDecrypted: true,
                } as never,
            },
        });
        // Unrelated prompt doc mutation must trigger 0 template collection renders.
        expect(templateRenders).toBe(rendersBeforeArtifactMutation);

        catalogSpy.mockClear();
        const docHook = await renderHook(() => usePromptCollection('doc', ''));
        // For doc kind, invocations catalog must be disabled (null scope).
        const invocationsCalls = catalogSpy.mock.calls.filter(([key]) => key === 'invocations');
        expect(invocationsCalls.at(-1)?.[1]).toBeNull();

        await docHook.unmount();
        await templateHook.unmount();
    });
});
