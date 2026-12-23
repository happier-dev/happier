import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

const { ApprovalProfileSelectionList } = await import('./presentApprovalProfileSelection');

it('says at your approval settings, and only there, that people in the conversation act in your Account', async () => {
  const screen = await renderScreen(<ApprovalProfileSelectionList profileId={null}
    profiles={[{ id: 'custom:careful', name: 'Careful agent' }]} onSelect={() => {}} onClose={() => {}} />);
  const text = screen.getTextContent();
  const consequence = t('workflows.triggers.guided.profile.applies.yourSettingsInConversation');
  const accountChoice = t('workflows.triggers.guided.profile.applies.yourSettings');
  // The list also lays out a measuring copy, so each row may appear more than once.
  expect(text).toContain(`${accountChoice} ${consequence}`);
  expect(text.split(consequence)).toHaveLength(text.split(accountChoice).length);
  expect(text).toContain('Careful agent');
});
