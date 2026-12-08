import { describe, expect, it, vi } from 'vitest';
import { buildDocPassageMargin, type DocPassageMarginMessage } from './docPassageMargin';
import { projectDisplayedSkillLibraryItems } from '@/sync/domains/skills/useSkillsLibrary';
import type { SkillListItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import {
    applyPromptLibraryCatalogAcknowledgedRecord,
    applyPromptLibraryCatalogSnapshot,
    publishPromptLibrarySkillRulesDraft,
    resetPromptLibraryCatalogSnapshotsForTests,
    subscribePromptLibraryCatalogRow,
} from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

describe('W17-C UI Artifacts, Docs & Prompt Library cost contracts', () => {
    it('preserves unchanged thread identities in buildDocPassageMargin across staggered arrivals (O(N) vs O(N^2))', () => {
        const blocks = Array.from({ length: 60 }, (_, i) => `Paragraph number ${i} has a unique anchor phrase token-${i} inside it.\n\n`);
        const source = blocks.join('');
        const revision = { headerVersion: 1, bodyVersion: 2 };
        const olderRevision = { headerVersion: 1, bodyVersion: 1 };

        const docRef = { kind: 'doc' as const, artifactId: 'doc-1', serverId: 'home-1' };
        const threads = blocks.map((_, i) => {
            const quote = `unique anchor phrase token-${i}`;
            const start = source.indexOf(quote);
            const target = { ref: docRef, revision: olderRevision, range: { start, end: start + quote.length }, quote };
            const root: DocPassageMarginMessage = {
                id: `msg-${i}`,
                discussionId: `disc-${i}`,
                seq: 1,
                authorAccountId: 'acct-1',
                createdAt: 1000 + i,
                replyTarget: { kind: 'doc_passage', doc: { ref: docRef, revision: olderRevision } },
                content: {
                    kind: 'doc_passage_comment',
                    passage: target,
                    content: { v: 1, parts: [{ t: 'text', text: `Comment ${i}` }] },
                },
            };
            return { discussionId: `disc-${i}`, messages: [root] };
        });

        const first = buildDocPassageMargin({ source, revision, threads: threads.slice(0, 50) });
        expect(first.threads).toHaveLength(50);

        const second = buildDocPassageMargin({ source, revision, threads: threads.slice(0, 51) });
        expect(second.threads).toHaveLength(51);

        // Every unchanged thread must keep its exact object identity across staggered arrivals!
        const firstById = new Map(first.threads.map(t => [t.discussionId, t]));
        let preserved = 0;
        for (const thread of second.threads) {
            if (firstById.get(thread.discussionId) === thread) preserved += 1;
        }
        expect(preserved).toBe(50);
    });

    it('avoids JSON.stringify thrash and unrelated-key subscriber fan-out in promptLibraryCatalogSnapshot', () => {
        resetPromptLibraryCatalogSnapshotsForTests();
        const scope: ServerAccountScope = { serverId: 'srv-1', accountId: 'acct-1' };
        const rules = Array.from({ length: 100 }, (_, i) => ({
            id: `r-${i}`,
            skillId: `skill-${i}`,
            target: { t: 'allMachines' as const },
            enabled: true,
            createdAt: 1000,
            updatedAt: 1000,
        }));
        applyPromptLibraryCatalogSnapshot(scope, {
            catalog: {
                status: 'ready',
                rows: [
                    { revision: 1, record: { key: 'skill-rules', value: { v: 1, rules } } },
                    { revision: 1, record: { key: 'folders', value: { v: 1, folders: [], artifactHeadersById: {}, deletedLegacyFolderIds: [] } } },
                ],
                tombstones: [],
                diagnostics: [],
            },
            rawSettings: {},
            sourceSettingsVersion: 1,
        }, true);

        const folderListener = vi.fn();
        const unsub = subscribePromptLibraryCatalogRow(scope, 'folders', folderListener);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            for (let i = 0; i < 10; i += 1) {
                publishPromptLibrarySkillRulesDraft(scope, `skill-${i}`, [
                    { id: `d-${i}`, target: { t: 'allMachines' }, enabled: false, createdAt: 1000, updatedAt: 2000 + i },
                ]);
            }
            applyPromptLibraryCatalogAcknowledgedRecord(
                scope,
                { key: 'skill-usage', value: { v: 1, lastUsedAt: { 'skill-0': 5000 } } },
                2,
                true,
            );
            expect(folderListener).toHaveBeenCalledTimes(0);
            expect(stringifySpy.mock.calls.length).toBe(0);
        } finally {
            stringifySpy.mockRestore();
            unsub();
            resetPromptLibraryCatalogSnapshotsForTests();
        }
    });

    it('projects live skill rules in O(S + R) without JSON.stringify and preserves unchanged row identities', () => {
        const skillCount = 200;
        const ruleCount = 400;
        let skillIdReads = 0;

        const rules = Array.from({ length: ruleCount }, (_, i) => {
            const targetId = `skill-${i % skillCount}`;
            const rule = {
                id: `rule-${i}`,
                skillId: targetId,
                target: { t: 'allMachines' as const },
                enabled: true,
                createdAt: 1000,
                updatedAt: 1000,
            };
            Object.defineProperty(rule, 'skillId', {
                enumerable: true,
                get() {
                    skillIdReads += 1;
                    return targetId;
                },
            });
            return rule;
        });

        const baseItems: SkillListItemV1[] = Array.from({ length: skillCount }, (_, i) => ({
            skillId: `skill-${i}`,
            name: `Skill ${i}`,
            description: `Desc ${i}`,
            revision: '1:1',
            rules: [],
            trust: 'text_only',
            cost: { descriptionTokens: 5, bodyTokens: 10 },
            provenance: { kind: 'written' },
            modified: false,
            updatePolicy: 'manual',
            createdAt: 1000,
            migratedFromContext: false,
            userInvocable: true,
            folderId: null,
        }));

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const projected = projectDisplayedSkillLibraryItems(baseItems, { rules }, { lastUsedAt: { 'skill-0': 5000 } });
            expect(projected).toHaveLength(skillCount);
            expect(projected[0]?.lastUsedAt).toBe(5000);
            expect(projected[0]?.rules).toHaveLength(2);
            // O(S + R) grouping reads rule.skillId once per rule (<= 600); old O(S * R) did 80,000 reads!
            expect(skillIdReads).toBeLessThanOrEqual(600);
            expect(stringifySpy.mock.calls.length).toBe(0);

            // Second identical projection returns exact same array reference with 0 JSON.stringify calls.
            const second = projectDisplayedSkillLibraryItems(projected, { rules }, { lastUsedAt: { 'skill-0': 5000 } });
            expect(second).toBe(projected);
            expect(stringifySpy.mock.calls.length).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
