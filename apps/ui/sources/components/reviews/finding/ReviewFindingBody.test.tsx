import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { ReviewFindingBody, ReviewFindingCodeCorner } from './ReviewFindingBody';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
afterEach(standardCleanup);

const finding = { id: 'finding', title: 'Discount is added', summary: 'The total grows.', severity: 'high' as const,
    category: 'correctness' as const, filePath: 'totals.py', startLine: 8 };
const body = (patch: string) => <ReviewFindingBody rowId="finding" finding={{ ...finding, patch }} reviewers={[]} conversation={null} />;

it('draws a suggested fix whose diff names no line numbers, without inventing any', async () => {
    const screen = await renderScreen(body('@@\n def discounted_total(prices, percent):\n-    return total(prices) * (1 + percent / 100)\n+    return total(prices) * (1 - percent / 100)'));
    const where = screen.findHostByTestId('review-finding-where:finding');
    expect(where).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).toMatch(/1 \+ percent/);
    expect(text).toMatch(/1 - percent/);
    expect(text).not.toContain('@@');
});

it('draws no empty code box for a patch without any changed line', async () => {
    const screen = await renderScreen(body('@@ -8 +8 @@'));
    expect(screen.findHostByTestId('review-finding-where:finding')).toBeNull();
});

it('leads a card with how the finding is known and keeps the reason apart', async () => {
    const card = (evidence: string) => <ReviewFindingBody rowId="finding" finding={{ ...finding, evidence }} reviewers={[]} conversation={null} arrange={parts => parts.verified} />;
    const screen = await renderScreen(card('Ran `totals.test.py` with v1.2. The total grows to 110.'));
    expect(screen.getTextContent()).toMatch(/v1\.2\s*The total grows to 110\.$/);
    expect(screen.findHostByTestId('review-finding-how-more')).not.toBeNull();
    await screen.update(card('Read the code, didn’t run it.'));
    expect(screen.getTextContent()).toBe('Read the code, didn’t run it');
    expect(screen.findHostByTestId('review-finding-how-more')).toBeNull();
});

it('says that a finding was only read, on its page and on a card, also without any words of the reviewer', async () => {
    const check = { kind: 'read' as const, word: 'Only read', lead: 'Read the code, didn’t run it' };
    const screen = await renderScreen(<ReviewFindingBody rowId="finding" finding={finding} check={check} reviewers={[]} conversation={null} />);
    expect(screen.findHostByTestId('review-finding-verified:finding')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Read the code, didn’t run it');
    await screen.update(<ReviewFindingBody rowId="finding" finding={{ ...finding, evidence: 'The sum adds the discount.' }} check={check} reviewers={[]} conversation={null} arrange={parts => parts.verified} />);
    expect(screen.getTextContent()).toMatch(/^Read the code, didn’t run it\s*The sum adds the discount\.$/);
});

it('shows the kept picture once: under what was tried on the page, and at the top of a card', async () => {
    const check = { kind: 'tried' as const, word: 'Codex says it tried this', lead: 'Codex says it ran a test',
        evidence: { kind: 'test' as const, testResultRef: 'check', status: 'failed' as const, summary: 'Paid with a voucher', expected: 'Paid', observed: 'Refused' },
        picture: { title: 'Paid with a voucher', width: 800, height: 600, source: { enabled: true, source: { kind: 'uri' as const, uri: 'data:image/png;base64,AA==' } } } };
    const pictures = () => screen.findAllHostsByTestId('review-finding-check:picture').length;
    const screen = await renderScreen(<ReviewFindingBody rowId="finding" finding={finding} check={check} reviewers={[]} conversation={null} />);
    expect(pictures()).toBe(1);
    await screen.update(<ReviewFindingBody rowId="finding" finding={finding} check={check} reviewers={[]} conversation={null} arrange={parts => parts.verified} />);
    expect(pictures()).toBe(0);
    await screen.update(<ReviewFindingBody rowId="finding" finding={finding} check={check} reviewers={[]} conversation={null} arrange={parts => parts.picture} />);
    expect(pictures()).toBe(1);
});

it('uses the captured filename and only three selected lines for a file finding with a long excerpt', async () => {
    const comment = buildReviewCommentFixture({
        anchor: { kind: 'file', filePath: 'before/old-totals.py' },
        snapshot: {
            kind: 'text', beforeContext: ['Before the selected lines'], afterContext: ['After the selected lines'],
            selectedLines: Array.from({ length: 128 }, (_, i) => `selected line ${i + 1}`),
            selectedLinesHash: 'a'.repeat(64), contextWindowHash: 'b'.repeat(64), capturedAt: 1, source: 'workingTree',
            isUncommitted: true, isUntracked: false, truncated: false, hasBidiControls: false, likelyMinified: false,
        },
    });
    const screen = await renderScreen(<ReviewFindingCodeCorner finding={{ ...finding, filePath: 'after/new-totals.py' }} excerptOf={comment} />);
    expect(screen.getTextContent()).toMatch(/old-totals\.py\s*selected line 1\s*selected line 2\s*selected line 3$/);
});

it('shows the explanation for a Document finding without fabricating a file excerpt', async () => {
    const screen = await renderScreen(<ReviewFindingBody rowId="document" finding={{ id: 'document', title: 'The condition is ambiguous',
        summary: 'The policy gives two deadlines.', severity: 'high', category: 'correctness' }}
        reviewers={[]} conversation={null} arrange={parts => <>{parts.code}{parts.why}</>} />);
    expect(screen.getTextContent()).toBe('The policy gives two deadlines.');
});
