import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ReviewDetailView, type ReviewDetailViewProps } from './ReviewDetailView';

const dimensions = vi.hoisted(() => ({
  value: { width: 1200, height: 800, scale: 1, fontScale: 1 },
  listeners: new Set<() => void>(),
}));
vi.mock('react-native', async () => {
  const react = await import('react');
  return (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => dimensions.value, addEventListener: () => ({ remove() {} }) },
    useWindowDimensions: () => react.useSyncExternalStore(listener => {
      dimensions.listeners.add(listener);
      return () => { dimensions.listeners.delete(listener); };
    }, () => dimensions.value),
  });
});
afterEach(standardCleanup);

it('keeps Findings out of viewport updates and resizes the presented Changes viewport', async () => {
  let roundProjections = 0;
  const rounds = new Proxy<ReviewDetailViewProps['rounds']>([], {
    get(target, key, receiver) {
      if (key === 'find') roundProjections++;
      return Reflect.get(target, key, receiver);
    },
  });
  const props = { title: 'Review', meta: [], menu: [], glance: null, rounds, selectedRound: 1,
    onSelectRound() {}, tabs: [{ id: 'findings' }, { id: 'changes' }], onSelectTab() {}, children: null } satisfies Omit<ReviewDetailViewProps, 'activeTab'>;
  const screen = await renderScreen(<ReviewDetailView {...props} activeTab="findings" />);
  const resize = async (height: number) => act(async () => {
    dimensions.value = { ...dimensions.value, height };
    dimensions.listeners.forEach(listener => listener());
  });
  const layout = async (height: number) => act(async () => {
    screen.findByType(ItemList).props.onLayout?.({ nativeEvent: { layout: { width: 1200, height } } });
  });
  try {
    const initial = roundProjections;
    const initialSubscriptions = dimensions.listeners.size;
    await resize(600);
    await layout(550);
    expect(roundProjections).toBe(initial);
    await screen.update(<ReviewDetailView {...props} activeTab="changes" />);
    expect(dimensions.listeners.size).toBe(initialSubscriptions + 1);
    const changes = () => screen.findHostByTestId('review-detail:panel:changes')?.props.style.height;
    expect(changes()).toBe(600);
    const shown = roundProjections;
    await resize(500);
    expect(changes()).toBe(500);
    await layout(460);
    expect(changes()).toBe(460);
    expect(roundProjections).toBe(shown);
    await screen.update(<ReviewDetailView {...props} activeTab="findings" />);
    expect(dimensions.listeners.size).toBe(initialSubscriptions);
    const hidden = roundProjections;
    await resize(700);
    await layout(650);
    expect(roundProjections).toBe(hidden);
  } finally { await screen.unmount(); }
});
