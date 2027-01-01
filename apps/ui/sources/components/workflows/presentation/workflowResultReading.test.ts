import { describe, expect, it } from 'vitest';

import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { readWorkflowResultRows, readWorkflowResultTechnicalLines, readWorkflowValueText } from './workflowResultReading';

describe('authored Workflow result JSON', () => {
    it('shows an opened pull request as a link alongside the attachment remedy', () => {
        const url = 'https://example.test/pr/42';
        const message = 'Link the existing pull request to this Session.';
        const value = {
            success: true, result: 'created', nextAction: { kind: 'none' },
            pullRequest: { number: 42, title: 'Ship the change', url, state: 'open', baseBranch: 'main', headBranch: 'feature',
                provider: { id: 'fixture', kind: 'github', displayName: 'Fixture', baseUrl: 'https://example.test', nameWithOwner: 'acme/repo' } },
            outcome: { v: 1, kind: 'effect_applied_with_warning', errorCode: 'COMMAND_FAILED',
                effect: { kind: 'pull_request', url, number: 42 }, nextActions: [], message },
        };
        expect(readWorkflowResultRows(value)).toEqual([
            expect.objectContaining({ href: url, text: 'Ship the change' }),
            expect.objectContaining({ text: message }),
        ]);
    });

    it('reads a persisted Review response with dates and without internal identities', () => {
        const startedAt = 1795166538066;
        const finishedAt = 1795166746168;
        const value = {
            review: { projectSourceId: null, workflowId: null, subjectKind: 'comparison', sourceKind: 'direct',
                state: 'completed', currentRoundOrdinal: 1, startedAt, finishedAt, reviewId: 'review-id',
                createdAt: startedAt, updatedAt: finishedAt, counts: { total: 2, needsDecision: 2 } },
            human: { reviewId: 'review-id', roundOrdinal: 1, requests: [], verdicts: [],
                needsYou: { reviewId: 'review-id', roundOrdinal: 1, reason: 'review_needs_you',
                    needsYou: true, requestedVerdict: true, pendingDecisions: true, canSubmitVerdict: true } },
        };
        const rows = readWorkflowResultRows(value);
        const text = rows?.map(row => row.text).join(' ');
        expect(text).toContain(t('reviewWalkthrough.collection.stateCompleted'));
        expect(text).toContain(t('reviewWalkthrough.detail.findingsCount', { count: 2 }));
        expect(text).toContain(formatWithCachedDateTimeFormatter(finishedAt, getPreferredLanguage(), {
            dateStyle: 'medium', timeStyle: 'short',
        }));
        expect(text).not.toContain(String(startedAt));
        expect(text).not.toContain(String(finishedAt));
        expect(text).not.toContain('review-id');
    });

    it('reads Action policy profiles by name while keeping their identifiers out of the result pane', () => {
        const profile = { id: 'profile-id', profile: { id: 'profile-id', name: 'Release policy' },
            access: 'owner', ownerAccountId: 'owner-id', ownerDisplayName: 'Ada',
            revision: { headerVersion: 1, bodyVersion: 1 } };
        const value = { profiles: [profile] };
        const rows = readWorkflowResultRows(value);
        expect(rows?.map(row => row.text).join(' ')).toContain('Release policy');
        expect(rows?.map(row => row.text).join(' ')).not.toMatch(/profile-id|owner-id/);
        // Authored records under the same key stay the author's: their exact values read in Technical details.
        expect(readWorkflowResultTechnicalLines({ profiles: [{ id: 'author-id', note: 'authored JSON' }] }).map(line => line.value))
            .toContain('author-id');
    });

    it('says in words why a saved reading has no number, however deep it lies, and never its code', () => {
        const unavailable = { kind: 'unavailable', reason: 'malformed_report' };
        const malformed = t('experiments.readingProblems.malformed', { wrote: null });
        expect(readWorkflowResultRows(unavailable)).toBeNull();
        expect(readWorkflowValueText(unavailable)).toBe(malformed);
        expect(readWorkflowResultRows({ reading: unavailable })?.map(row => row.text)).toEqual([malformed]);
        const nested = readWorkflowResultTechnicalLines({ readings: [{ reading: unavailable, source: { environment: 'test' } }],
            verdict: { status: 'not_known', conditions: [{ status: 'not_known', reason: 'missing_report' }] } });
        expect(nested.map(line => line.value)).toEqual(expect.arrayContaining([malformed, t('experiments.readingProblems.missing'), 'test']));
        expect(JSON.stringify(nested)).not.toMatch(/malformed_report|missing_report/);
        // A code of a newer computer has no words yet; a reason a person wrote has its own.
        expect(readWorkflowValueText({ kind: 'unavailable', reason: 'sensor_asleep' })).toBe(t('workflows.input.unreadableAnswer'));
        expect(readWorkflowValueText({ kind: 'unavailable', reason: 'The shop was closed' })).toContain('The shop was closed');
    });

    it('says that a Fix had nothing accepted to work on', () => {
        expect(readWorkflowResultRows({ status: 'unchanged', commentIds: [] })?.map(row => row.text))
            .toEqual([t('reviewWalkthrough.detail.applyUnchanged')]);
        expect(readWorkflowResultRows({ status: 'unchanged', note: 'authored' })).toHaveLength(2);
    });

    it('retains authored fields that happen to resemble loop bookkeeping', () => {
        const authored = { index: 7, status: 'needs_review', results: { answer: 'ok' }, owner: 'Alice' };
        const row = readWorkflowResultRows([authored])?.[0];
        for (const value of ['7', 'needs_review', 'ok', 'Alice']) {
            expect(row?.text).toContain(value);
            expect(readWorkflowValueText({ nested: authored })).toContain(value);
        }
    });

    it('reads a loop or parallel container by its items only when its invocation says it is one', () => {
        const loop = readWorkflowResultRows([{ index: 0, status: 'completed', results: { check: 'passed' } }], undefined, 'loop');
        expect(loop?.[0]).toMatchObject({ label: t('workflows.run.resultItem', { n: 1 }), text: 'passed' });
        const parallel = readWorkflowResultRows([{ branchId: 'docs', status: 'completed', results: { write: 'done' } }], undefined, 'parallel');
        expect(parallel?.[0]?.text).toBe('done');
        expect(parallel?.[0]?.label).not.toContain('resultItem');
        // Nested values keep every field, even inside a container's entry.
        const nested = readWorkflowResultRows([{ index: 0, status: 'completed', results: { check: { index: 2, status: 'x', results: { a: 1 } } } }], undefined, 'loop');
        expect(nested?.[0]?.text).toContain('x');
    });

    it('says a blank field is empty instead of drawing its label over nothing', () => {
        expect(readWorkflowResultRows({ flakes: '', summary: 'Two fixed' })?.map(row => row.text))
            .toEqual([t('workflows.page.inspector.none'), 'Two fixed']);
    });

    it('retains authored items and cursor when the producer declares those fields', () => {
        const value = { items: ['First', 'Second'], cursor: 'chapter two' };
        const titles = { items: 'Chapters', cursor: 'Reading position' };
        expect(readWorkflowResultRows(value, titles)).toEqual([
            expect.objectContaining({ label: 'Chapters', text: expect.stringContaining('First') }),
            expect.objectContaining({ label: 'Reading position', text: 'chapter two' }),
        ]);
    });

    it('reads an empty list one way whether it arrives bare or as a page, and never shows the page cursor', () => {
        // FIN-DESIGN-ACCEPT-3 R3: `[]` in one place, "Items None / Cursor None" in another.
        const none = t('workflows.page.inspector.none');
        expect(readWorkflowResultRows([])).toBeNull();
        expect(readWorkflowValueText([])).toBe(none);
        expect(readWorkflowResultRows({ items: [], cursor: null })).toBeNull();
        expect(readWorkflowValueText({ items: [], cursor: null })).toBe(none);
        const page = readWorkflowResultRows({ items: ['First', 'Second'], cursor: 'page-2' });
        expect(page?.map(row => row.text)).toEqual(['First', 'Second']);
        expect(page?.map(row => row.label).join(' ')).not.toMatch(/cursor/i);
    });
});
