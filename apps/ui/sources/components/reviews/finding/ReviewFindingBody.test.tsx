import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ReviewFindingBody } from './ReviewFindingBody';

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
