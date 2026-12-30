import React from 'react';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { TodoChecklist } from './TodoChecklist';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).installReactNativeWebMock()());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).installUnistylesMock()());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

it('gives a cancelled task its own visible status without marking it checked', async () => {
    const screen = await renderScreen(<TodoChecklist items={[
        { title: 'Send the draft', status: 'cancelled', testID: 'cancelled-task' },
        { title: 'Write the draft', status: 'completed', testID: 'completed-task' },
    ]} />);
    expect(screen.findHostByTestId('cancelled-task')?.props.accessibilityState.checked).toBe(false);
    expect(screen.getTextContent()).toContain('status.canceled');
    expect(screen.findHostByTestId('completed-task')?.props.accessibilityState.checked).toBe(true);
});
