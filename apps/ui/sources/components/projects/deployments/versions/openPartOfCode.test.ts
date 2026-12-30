import { expect, it, vi } from 'vitest';

import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

it('tells the agent where the change lies and what exactly it does', async () => {
    const { partOfCodeWish } = await import('./openPartOfCode');
    const entry: PageEditorEntry = { id: 'corners', by: { kind: 'person' }, hidden: false, device: 'phones', partKind: 'button', partName: null,
        payload: { kind: 'style', target: { kind: 'selector', selector: '.buy', matchCount: 1 }, property: 'border-radius', value: '24px' } };
    const wish = partOfCodeWish({ name: 'Warm teapot', key: 'warm-teapot', pageAddress: 'https://shop.example.com/shop/teapot?from=mail', entries: [entry] });
    expect(wish).toContain('warm-teapot');
    expect(wish).toContain('/shop/teapot');
    expect(wish).not.toContain('from=mail');
    expect(JSON.parse(wish.split('```json')[1]!.split('```')[0]!)).toEqual([{ part: 'button', screens: 'phones', kind: 'style', property: 'border-radius', value: '24px', target: { kind: 'selector', selector: '.buy', matchCount: 1 } }]);
});
