import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { SelectionListBackChip } from '../SelectionListBackChip';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(() => standardCleanup());

// Acceptance 78 N5: a pushed list under a sheet already titled by its parent draws the chevron alone; its name stays Back.
it('names an unlabelled back chip Back, never "Back to" nothing', async () => {
    const screen = await renderScreen(<SelectionListBackChip label="" onPress={() => {}} testID="chip" />);
    expect(screen.findByTestId('chip')?.props.accessibilityLabel).toBe(t('common.back'));
    await screen.unmount();
    const named = await renderScreen(<SelectionListBackChip label="Filters" onPress={() => {}} testID="chip" />);
    expect(named.findByTestId('chip')?.props.accessibilityLabel).toBe(t('selectionList.backTo', { label: 'Filters' }));
    await named.unmount();
});
