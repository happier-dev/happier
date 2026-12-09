import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScmComparison, ScmComparisonFile } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryResult } from '@happier-dev/protocol/scm/diffSummaryResult';
import type { SkillListItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { seedAdmittedArtifactRows } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

const parsePatchSpy = vi.hoisted(() => vi.fn());
const folderTreeObserver = vi.hoisted(() => ({
    renders: 0,
    onOpenCallbacks: [] as Array<(artifactId: string) => void>,
    routerPush: vi.fn(),
    routerReplace: vi.fn(),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: {
            push: folderTreeObserver.routerPush,
            replace: folderTreeObserver.routerReplace,
        },
    }).module;
});

vi.mock('@/components/artifacts/ArtifactFolderTree', () => ({
    useArtifactFolderCommands: () => ({ canWrite: true }),
    ArtifactFolderTree: React.memo(React.forwardRef(function MockArtifactFolderTree(
        props: Readonly<{ onOpenArtifact?: (artifactId: string) => void }>,
        _ref: React.ForwardedRef<unknown>,
    ) {
        folderTreeObserver.renders += 1;
        if (props.onOpenArtifact) folderTreeObserver.onOpenCallbacks.push(props.onOpenArtifact);
        return null;
    })),
}));

vi.mock('diff', async (importOriginal) => {
    const actual = await importOriginal<typeof import('diff')>();
    return {
        ...actual,
        parsePatch: (...args: Parameters<typeof actual.parsePatch>) => {
            parsePatchSpy(...args);
            return actual.parsePatch(...args);
        },
    };
});

import { readWalkthroughStopContext, buildWalkthroughReading } from '@/components/sessions/files/walkthrough/walkthroughReading';
import {
    resolveOpenApprovalSessionKeys,
    listApprovalArtifactIdsNeedingHydrationForSession,
} from '@/sync/domains/artifacts/approvalArtifacts';
import { projectDisplayedSkillLibraryItems } from '@/sync/domains/skills/useSkillsLibrary';

afterEach(() => {
    parsePatchSpy.mockClear();
    folderTreeObserver.renders = 0;
    folderTreeObserver.onOpenCallbacks.length = 0;
    folderTreeObserver.routerPush.mockClear();
    folderTreeObserver.routerReplace.mockClear();
});

function makeComparisonFile(index: number): ScmComparisonFile {
    const folder = `src/mod-${index % 5}`;
    const path = `${folder}/file-${index}.ts`;
    const occId = `occ-${index}`;
    const diff = [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        '@@ -1,2 +1,3 @@',
        ' const a = 1;',
        '+const b = 2;',
        ' export default a;',
    ].join('\n');
    return {
        path,
        previousPath: null,
        changeKind: 'modified',
        binary: false,
        lockfile: false,
        generated: false,
        evidence: { state: 'complete', unifiedDiff: diff },
        occurrences: [{
            id: occId,
            kind: 'hunk',
            before: { startLine: 1, lineCount: 2 },
            after: { startLine: 1, lineCount: 3 },
        }],
    } as unknown as ScmComparisonFile;
}

describe('W31-X UI Walkthrough, Approvals & Skills cost contracts', () => {
    it('readWalkthroughStopContext resolves one stop without calling parsePatch or building the full walkthrough', () => {
        const files = Array.from({ length: 60 }, (_, index) => makeComparisonFile(index));
        const comparison: ScmComparison = {
            inventory: { state: 'complete', files },
        } as unknown as ScmComparison;
        const stops = Array.from({ length: 10 }, (_, stopIndex) => ({
            id: `stop-${stopIndex + 1}`,
            title: `Stop ${stopIndex + 1}`,
            explanationMarkdown: `Explanation ${stopIndex + 1}`,
            changeRefs: [
                `occ-${stopIndex * 6}`,
                `occ-${stopIndex * 6 + 1}`,
            ],
        }));
        const saved: ScmDiffSummaryResult = {
            output: {
                success: true,
                comparison,
                outputs: {
                    walkthrough: {
                        state: 'complete',
                        value: {
                            title: 'Big PR',
                            intro: 'Intro',
                            stops,
                            otherChangeRefs: [],
                        },
                    },
                },
            },
        } as unknown as ScmDiffSummaryResult;

        parsePatchSpy.mockClear();
        const ctx = readWalkthroughStopContext(saved, 'stop-5');
        expect(ctx).toEqual({
            number: 5,
            fileName: 'file-24.ts',
            rangeLabel: 'L1–3',
        });
        expect(parsePatchSpy).toHaveBeenCalledTimes(0);

        // Parity check against buildWalkthroughReading
        const full = buildWalkthroughReading({
            comparison,
            walkthrough: saved.output.success ? saved.output.outputs?.walkthrough ?? null : null,
            analysis: null,
            reviewed: null,
        });
        const fullStop = full.stops.find((s) => s.id === 'stop-5')!;
        expect(ctx?.number).toBe(fullStop.number);
        expect(ctx?.rangeLabel).toBe(fullStop.files[0]?.rangeLabel ?? null);
    });

    it('resolveOpenApprovalSessionKeys and legacy hydration matching run in O(R + S) rather than O(R * S)', () => {
        const sessionCount = 200;
        let sessionIdReads = 0;
        const knownSessionAddresses = Array.from({ length: sessionCount }, (_, index) => {
            const sessionId = `sess-${index}`;
            const serverId = 'srv-main';
            return {
                get sessionId() {
                    sessionIdReads += 1;
                    return sessionId;
                },
                serverId,
            };
        });

        const exactReferences = Array.from({ length: 50 }, (_, index) => ({
            kind: 'exact' as const,
            address: { sessionId: `sess-${index * 2}`, serverId: 'srv-main' },
        }));

        sessionIdReads = 0;
        const keys = resolveOpenApprovalSessionKeys(exactReferences, knownSessionAddresses);
        expect(keys.size).toBe(50);
        // Indexing knownSessionAddresses reads each sessionId once (~200 reads + 50 exact matches), never 50 * 200 = 10,000.
        expect(sessionIdReads).toBeLessThan(sessionCount * 3);

        // Legacy session reference hydration across 40 artifacts must not scan all 200 knownSessionAddresses per artifact.
        const artifacts: DecryptedArtifact[] = Array.from({ length: 40 }, (_, index) => ({
            id: `apr-${index}`,
            header: {
                kind: 'approval_request.v1',
                approvalStatus: 'open',
                actionId: 'review.start',
                sessionId: 'sess-10',
            },
            isDecrypted: true,
            draft: false,
            headerVersion: 1,
            seq: index + 1,
            createdAt: 1000,
            updatedAt: 1000,
        }) as unknown as DecryptedArtifact);

        sessionIdReads = 0;
        const hydrationIds = listApprovalArtifactIdsNeedingHydrationForSession(
            artifacts,
            { sessionId: 'sess-10', serverId: 'srv-main' },
            knownSessionAddresses,
            ['review.start'],
        );
        expect(hydrationIds).toHaveLength(40);
        expect(sessionIdReads).toBeLessThanOrEqual(sessionCount * 2);
    });

    it('projectDisplayedSkillLibraryItems avoids cloning unchanged skill objects before early return', () => {
        let ownKeysCalls = 0;
        const items: SkillListItemV1[] = Array.from({ length: 100 }, (_, index) => {
            const base: SkillListItemV1 = {
                skillId: `skill-${index}`,
                name: `skill-${index}`,
                description: `Description ${index}`,
                revision: { headerVersion: 1, bodyVersion: 1 },
                provenance: { kind: 'written' },
                trust: 'yours',
                cost: { bodyTokens: 50, totalBytes: 200 },
                rules: [],
                migratedFromContext: false,
                userInvocable: true,
                disableModelInvocation: false,
                createdAt: 1000,
                updatedAt: 1000,
            } as unknown as SkillListItemV1;
            return new Proxy(base, {
                ownKeys(target) {
                    ownKeysCalls += 1;
                    return Reflect.ownKeys(target);
                },
            });
        });

        const result = projectDisplayedSkillLibraryItems(items, { rules: [] }, { lastUsedAt: {} });
        expect(result).toBe(items);
        expect(ownKeysCalls).toBe(0);
    });

    it('PromptFoldersScreen does not rerender or churn onOpenArtifact when prompt artifacts update', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { PromptFoldersScreen } = await import('@/components/settings/prompts/folders/PromptFoldersScreen');
        const previousState = storage.getState();
        try {
            storage.setState({ isDataReady: true });
            seedAdmittedArtifactRows([{
                id: 'doc-1',
                title: 'Prompt One',
                header: { kind: 'prompt_doc.v2', title: 'Prompt One' },
                access: 'owner',
                ownerAccountId: 'artifact-account',
                isDecrypted: true,
                headerVersion: 1,
                seq: 1,
                createdAt: 1000,
                updatedAt: 1000,
            }], storage);

            await renderScreen(<PromptFoldersScreen />);
            const baselineRenders = folderTreeObserver.renders;
            const initialOpen = folderTreeObserver.onOpenCallbacks.at(-1);
            expect(initialOpen).toBeTypeOf('function');

            for (let i = 1; i <= 5; i += 1) {
                await act(async () => {
                    seedAdmittedArtifactRows([{
                        id: 'doc-1',
                        title: `Prompt One v${i}`,
                        header: { kind: 'prompt_doc.v2', title: `Prompt One v${i}` },
                        access: 'owner',
                        ownerAccountId: 'artifact-account',
                        isDecrypted: true,
                        headerVersion: 1 + i,
                        seq: 1 + i,
                        createdAt: 1000,
                        updatedAt: 1000 + i,
                    }], storage);
                });
            }

            // Screen must NOT subscribe to the full promptLibrary artifact array just for click-time lookup.
            expect(folderTreeObserver.renders - baselineRenders).toBe(0);
            expect(folderTreeObserver.onOpenCallbacks.at(-1)).toBe(initialOpen);

            // Click-time lookup still resolves the latest artifact from storage and navigates to its route.
            initialOpen!('doc-1');
            expect(folderTreeObserver.routerPush).toHaveBeenCalledTimes(1);
        } finally {
            storage.setState(previousState, true);
        }
    });
});
