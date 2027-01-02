import { describe, expect, it } from 'vitest';
import { createReviewFindingIdentityV1, createReviewFindingMessageHashV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';

import {
    createReviewCommentLinkedIssueIdV1,
    createReviewCommentFingerprintV1,
    defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema,
    defineReviewCommentRevisionedSingleEntryPublicationPlanV1ProtocolSchema,
    parseReviewCommentPublicationPlanV1,
    preflightReviewCommentPublicationRoutingV1,
    redactReviewCommentSensitiveText,
    ReviewCommentPublicationPlanV1ProtocolSchema,
    ReviewCommentPublicationResultV1ProtocolSchema,
    ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema,
} from './comments.js';
import {
    defineProtocolLiteral,
    defineProtocolString,
    defineProtocolUnion,
} from '../protocol/index.js';

const publicationPlan = {
    target: {
        providerId: 'github',
        configuredAccountId: 'github-account-1',
        entryRef: {
            sourceId: 'github',
            kindId: 'pull-request',
            collisionScope: 'github:repository-1',
            entryId: '42',
        },
        subtarget: null,
    },
    baseRevision: 'base-1',
    headRevision: 'head-1',
    entries: [],
    verdict: { kind: 'approve' as const, body: 'Looks good.' },
};

describe('review comment helpers', () => {
    it('rejects reversed ranges through the canonical publication entry parser', () => {
        const plan = { ...publicationPlan, entries: [{ happierCommentId: 'range', expectedServerRevision: 1,
            anchor: { kind: 'range', filePath: 'src/main.ts', startLine: 10, endLine: 2 },
            snapshot: { kind: 'none', capturedAt: 1 }, body: 'Invalid range.' }] };
        expect(() => parseReviewCommentPublicationPlanV1(plan)).toThrow();
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse(plan).success).toBe(false);
        expect(defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(defineProtocolString()).safeParse(plan).success).toBe(false);
    });

    it('deduplicates canonically equivalent messages after a cross-round line shift', () => {
        const first = createReviewCommentFingerprintV1({ message: '  Cafe\u0301   is missing ',
            anchor: { kind: 'line', filePath: 'src/main.ts', line: 2 }, engineId: 'first' });
        const shifted = createReviewCommentFingerprintV1({ message: 'CAFÉ IS MISSING',
            anchor: { kind: 'range', filePath: 'src/main.ts', startLine: 20, endLine: 21 }, engineId: 'second' });
        expect(first.normalizedMessageHash).toBe(createReviewFindingMessageHashV1('CAFÉ IS MISSING'));
        expect(createReviewFindingIdentityV1({ path: 'src/main.ts', title: 'Missing value', fingerprint: first }))
            .toBe(createReviewFindingIdentityV1({ path: 'src/main.ts', title: 'Missing value', fingerprint: shifted }));
        expect(shifted.lineRange).toEqual({ startLine: 20, endLine: 21 });
    });
    it('admits canonical snapshot-less conversation publication without synthetic file content', () => {
        const plan = {
            ...publicationPlan,
            baseRevision: null,
            headRevision: null,
            entries: [{
                happierCommentId: 'canonical-conversation-comment',
                expectedServerRevision: 1,
                anchor: { kind: 'workspace', workspaceId: 'review-workspace' },
                snapshot: { kind: 'none', capturedAt: 1 },
                body: 'A conversation comment has no file snapshot.',
            }],
            verdict: null,
        };
        const canonical = parseReviewCommentPublicationPlanV1(plan);
        expect(ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema.parse(plan)).toEqual(canonical);
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.parse(plan)).toEqual(canonical);
        for (const snapshot of [
            { kind: 'none', capturedAt: -1 },
            { kind: 'none', capturedAt: 1, filePath: 'invented.ts' },
        ]) {
            expect(ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema.safeParse({
                ...plan, entries: [{ ...plan.entries[0], snapshot }],
            }).success).toBe(false);
        }
    });

    it('projects native publication identity through the same closed canonical plan', () => {
        const { configuredAccountId: _accountId, ...entryTarget } = publicationPlan.target;
        const nativePlan = { ...publicationPlan, target: {
            ...entryTarget, nativeService: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
        } };
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.parse(nativePlan)).toEqual(parseReviewCommentPublicationPlanV1(nativePlan));
        for (const target of [
            { ...nativePlan.target, configuredAccountId: 'synthetic-native' },
            { ...nativePlan.target, nativeService: { ...nativePlan.target.nativeService, token: 'secret' } },
        ]) {
            expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse({ ...nativePlan, target }).success).toBe(false);
        }
    });

    it('admits an anchored hosted patch snapshot without the full file length', () => {
        const snapshot = {
            kind: 'text',
            selectedLines: ['return subtotal'],
            beforeContext: [],
            afterContext: [],
            selectedLinesHash: 'selected-lines-hash',
            contextWindowHash: 'context-window-hash',
            capturedAt: 1,
            source: 'diffSide',
            isUncommitted: false,
            isUntracked: false,
            truncated: false,
            hasBidiControls: false,
            likelyMinified: false,
            diffContext: { side: 'after', baseSha: 'abcdef1', headSha: '1234567' },
        };
        const plan = {
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
            entries: [{
                happierCommentId: 'hosted-patch-finding',
                expectedServerRevision: 1,
                anchor: { kind: 'line', filePath: 'totals.py', line: 3, side: 'after' },
                snapshot,
                body: 'Include the final price in the total.',
            }],
        };
        const schema = defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(
            defineProtocolString({ pattern: '^[0-9a-f]{7,64}$' }),
        );
        const canonical = parseReviewCommentPublicationPlanV1(plan);
        expect(schema.safeParse(canonical)).toEqual({ success: true, data: canonical });

        for (const fileLength of [3, -1]) {
            const candidate = {
                ...plan,
                entries: [{ ...plan.entries[0], snapshot: { ...snapshot, fileLength } }],
            };
            expect(schema.safeParse(candidate).success).toBe(fileLength >= 0);
        }
    });

    it('qualifies issue links beyond a provider-local number', () => {
        const base = {
            source: { pluginId: 'happier.scm.github', localId: 'github' },
            kindId: 'issue',
            entryId: '42',
        } as const;
        expect(createReviewCommentLinkedIssueIdV1({
            ...base,
            collisionScope: 'github:example/repository',
        })).not.toBe(createReviewCommentLinkedIssueIdV1({
            ...base,
            collisionScope: 'github:other/repository',
        }));
    });

    it('publishes closed manifest schemas for plans and exact-cardinality results', () => {
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse(publicationPlan).success).toBe(true);
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse({
            ...publicationPlan,
            verdict: null,
        }).success).toBe(false);

        for (const kindId of ['review-thread', 'review-comment', 'repository']) {
            const candidate = {
                ...publicationPlan,
                target: {
                    ...publicationPlan.target,
                    subtarget: { kindId, targetId: 'nested-1' },
                },
            };
            const manifestAccepted = ReviewCommentPublicationPlanV1ProtocolSchema.safeParse(candidate).success;
            let runtimeAccepted = true;
            try {
                parseReviewCommentPublicationPlanV1(candidate);
            } catch {
                runtimeAccepted = false;
            }
            expect(manifestAccepted).toBe(runtimeAccepted);
        }

        const githubRevisioned = defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(
            defineProtocolString({ pattern: '^[0-9a-f]{7,64}$' }),
        );
        expect(githubRevisioned.safeParse({
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
        }).success).toBe(true);
        expect(githubRevisioned.safeParse({
            ...publicationPlan,
            baseRevision: null,
            headRevision: null,
        }).success).toBe(false);
        expect(githubRevisioned.safeParse({
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
            verdict: { kind: 'requestChanges', body: 'Please revise.' },
        }).success).toBe(true);
        const providerNarrowed = defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(
            defineProtocolString({ pattern: '^[0-9a-f]{7,64}$' }),
            defineProtocolUnion([
                defineProtocolLiteral('approve'),
                defineProtocolLiteral('comment'),
            ]),
        );
        expect(providerNarrowed.safeParse({
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
            verdict: { kind: 'requestChanges', body: 'Please revise.' },
        }).success).toBe(false);
        const githubSingleComment = defineReviewCommentRevisionedSingleEntryPublicationPlanV1ProtocolSchema(
            defineProtocolString({ pattern: '^[0-9a-f]{7,64}$' }),
        );
        const singleEntry = {
            happierCommentId: 'comment-1',
            expectedServerRevision: 1,
            anchor: { kind: 'file' as const, filePath: 'src/example.ts' },
            snapshot: {
                kind: 'too_large' as const,
                filePath: 'src/example.ts',
                sizeBytes: 12,
                capBytes: 8,
                capturedAt: 1,
            },
            body: 'Publish one comment.',
        };
        expect(githubSingleComment.safeParse({
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
            entries: [singleEntry],
            verdict: null,
        }).success).toBe(true);
        const summaryPlan = { ...publicationPlan, baseRevision: 'abcdef1', headRevision: '1234567',
            entries: [{ ...singleEntry, placement: 'summary' }] };
        expect(githubRevisioned.parse(summaryPlan)).toEqual(parseReviewCommentPublicationPlanV1(summaryPlan));
        expect(githubSingleComment.safeParse({
            ...publicationPlan,
            baseRevision: 'abcdef1',
            headRevision: '1234567',
            entries: [singleEntry, { ...singleEntry, happierCommentId: 'comment-2' }],
            verdict: null,
        }).success).toBe(false);
        expect(ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema.safeParse({
            ...publicationPlan,
            baseRevision: null,
            headRevision: null,
            entries: [singleEntry],
            verdict: null,
        }).success).toBe(true);
        expect(githubRevisioned.safeParse({
            ...publicationPlan,
            baseRevision: 'not-a-sha',
            headRevision: '1234567',
        }).success).toBe(false);
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse({
            ...publicationPlan,
            unexpected: true,
        }).success).toBe(false);
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse({
            ...publicationPlan,
            baseRevision: null,
            headRevision: null,
            entries: [{
                happierCommentId: 'comment-1',
                expectedServerRevision: 1,
                anchor: { kind: 'file', filePath: 'src/example.ts' },
                snapshot: {
                    kind: 'too_large',
                    filePath: 'src/example.ts',
                    sizeBytes: 12,
                    capBytes: 8,
                    capturedAt: 1,
                },
                body: 'Publish as an issue comment.',
            }],
            verdict: null,
        }).success).toBe(true);
        expect(ReviewCommentPublicationPlanV1ProtocolSchema.safeParse({
            ...publicationPlan,
            headRevision: null,
        }).success).toBe(false);

        expect(ReviewCommentPublicationResultV1ProtocolSchema.safeParse({
            publicationPlanId: 'p'.repeat(43),
            entries: [],
            verdict: {
                publicationCorrelationId: 'v'.repeat(43),
                outcome: { kind: 'published', externalRef: 'native-review-1' },
            },
        }).success).toBe(true);
        expect(ReviewCommentPublicationResultV1ProtocolSchema.safeParse({
            publicationPlanId: 'p'.repeat(43),
            entries: [],
            verdict: {
                publicationCorrelationId: 'v'.repeat(43),
                outcome: { kind: 'published' },
            },
        }).success).toBe(true);
        expect(ReviewCommentPublicationResultV1ProtocolSchema.safeParse({
            publicationPlanId: 'p'.repeat(43),
            entries: [],
            verdict: {
                publicationCorrelationId: 'v'.repeat(43),
                outcome: { kind: 'uncertain', externalRef: 'published-summary-1' },
            },
        }).success).toBe(true);
        expect(ReviewCommentPublicationResultV1ProtocolSchema.safeParse({
            publicationPlanId: 'not-a-correlation',
            entries: [],
            verdict: { kind: 'notRequested' },
        }).success).toBe(false);
    });

    it('publishes the canonical diff-less pre-claim routing helper', () => {
        const plan = parseReviewCommentPublicationPlanV1({
            ...publicationPlan,
            entries: [{
                happierCommentId: 'comment-1',
                expectedServerRevision: 1,
                anchor: { kind: 'finding', runId: 'run-1', findingId: 'finding-1' },
                snapshot: {
                    kind: 'too_large',
                    filePath: 'src/example.ts',
                    sizeBytes: 12,
                    capBytes: 8,
                    capturedAt: 1,
                },
                body: 'This finding has no file-scoped comment route.',
            }],
        });
        expect(preflightReviewCommentPublicationRoutingV1(plan)).toEqual({
            kind: 'ready',
            inlineEntryIndexes: [],
            verdictSummaryEntryIndexes: [0],
        });
    });

    it('redacts diagnostic secrets from review comment text', () => {
        const redacted = redactReviewCommentSensitiveText(
            'AUTH_TOKEN=abc123 --api-key live-secret custom-secret tokenCount=8 author=alice maxTokens=4096 AUTHOR_TOKEN=def456 AUTHORIZATION=ghi789 TOKENS=12-jkl',
            { redactedValues: ['custom-secret'] },
        );

        expect(redacted).toContain('AUTH_TOKEN=[REDACTED]');
        expect(redacted).toContain('--api-key [REDACTED]');
        expect(redacted).toContain('tokenCount=8 author=alice maxTokens=4096');
        expect(redacted).not.toMatch(/def456|ghi789|jkl/u);
        expect(redacted).not.toContain('abc123');
        expect(redacted).not.toContain('live-secret');
        expect(redacted).not.toContain('custom-secret');
    });

    it.each([
        ['run app --password abc123 now', 'run app --password [REDACTED] now'],
        ['run app --password hunter now', 'run app --password [REDACTED] now'],
        ['run app --api-key=hunter now', 'run app --api-key: [REDACTED] now'],
        ['run app --auth=hunter now', 'run app --auth=[REDACTED] now'],
        ['run app --credential hunter now', 'run app --credential [REDACTED] now'],
        ['run app --db-password abc123 now', 'run app --db-password [REDACTED] now'],
        ['run DB_PASS=abc123 app', 'run DB_PASS=[REDACTED] app'],
    ])('hides the option value in %s', (text, shown) => {
        expect(redactReviewCommentSensitiveText(text)).toBe(shown);
    });

    it('fingerprints a finding without the password it quotes, and ordinary findings by their own words', () => {
        const hash = (message: string) => createReviewCommentFingerprintV1({ message }).normalizedMessageHash;
        expect(hash('Remove DB_PASS=abc123 here')).toBe(hash('Remove DB_PASS=def456 here'));
        // The fingerprint this finding already had.
        expect(hash('Remove --password abc123 here')).toBe(createReviewFindingMessageHashV1('Remove --password [REDACTED] here'));
        expect(hash('The BYPASS=1 default is unsafe')).toBe(createReviewFindingMessageHashV1('The BYPASS=1 default is unsafe'));
    });

    it('builds stable fingerprints from redacted canonical message content', () => {
        const first = createReviewCommentFingerprintV1({
            ruleId: ' Security ',
            anchor: { kind: 'line', filePath: ' src/auth.ts ', line: 42 },
            message: 'Validate   TOKEN=first before use.',
            engineId: 'coderabbit',
        });
        const second = createReviewCommentFingerprintV1({
            ruleId: 'security',
            anchor: { kind: 'line', filePath: 'src/auth.ts', line: 42 },
            message: ' validate token=second before use. ',
            engineId: 'coderabbit',
        });

        expect(first.normalizedMessageHash).toMatch(/^[a-f0-9]{64}$/);
        expect(first.normalizedMessageHash).toBe(
            createReviewFindingMessageHashV1(redactReviewCommentSensitiveText('Validate TOKEN=first before use.')),
        );
        expect(first.normalizedMessageHash).toBe(second.normalizedMessageHash);
        expect(first.lineRange).toEqual({ startLine: 42, endLine: 42 });
        expect(JSON.stringify(first)).not.toContain('first');
        expect(JSON.stringify(second)).not.toContain('second');
    });
});
