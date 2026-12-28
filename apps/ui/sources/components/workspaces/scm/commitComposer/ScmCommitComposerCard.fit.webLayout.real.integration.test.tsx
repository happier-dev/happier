// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The in-app text size is device-local storage, outside the card.
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1 }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

it('keeps the whole Commit button inside a narrow Git panel when the branch name is long', async () => {
  const { lightTheme } = await import('@/theme');
  const { ScmCommitComposerCard } = await import('./ScmCommitComposerCard');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <View testID="panel" style={{ width: 242 }}>
      <ScmCommitComposerCard theme={lightTheme} commitActionLabel="Commit to feature/selected-proposals-for-review"
        draftMessage="Fix the total" onDraftMessageChange={() => {}} busy={false} status={null}
        commitAllowed commitBlockedMessage={null} onCommitFromMessage={() => {}} />
    </View>,
  ));
  const layout = await measureWebLayout(host, { viewport: { width: 400, height: 400 }, texts: [] });
  expect(layout.rect('scm-commit-submit').right).toBeLessThanOrEqual(layout.rect('panel').right);
  expect(layout.rect('scm-commit-submit').width).toBeGreaterThan(150);
});

it('keeps the Commit word visible beside the composer shortcuts in a 124 px card', async () => {
  const { lightTheme } = await import('@/theme');
  const { ScmCommitComposerCard } = await import('./ScmCommitComposerCard');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <View testID="panel" style={{ width: 124 }}>
      <ScmCommitComposerCard theme={lightTheme} commitActionLabel="Commit"
        draftMessage="Fix the total" onDraftMessageChange={() => {}} busy={false} status={null}
        commitMessageGeneratorEnabled onGenerateCommitMessageSuggestion={async () => ({ ok: true, message: 'Fix the total' })}
        pushShortcut={{ label: 'Push', disabled: false, busy: false, onPress() {} }}
        commitAllowed commitBlockedMessage={null} onCommitFromMessage={() => {}} />
    </View>,
  ));
  const layout = await measureWebLayout(host, {
    viewport: { width: 780, height: 400 }, texts: ['Commit'],
  });
  const button = layout.rect('scm-commit-submit');
  const [label] = layout.textRects('Commit');
  expect(label).toMatchObject({ clipped: false });
  expect(label!.textFragments).toHaveLength(1);
  expect(label!.textFragments![0]!.right).toBeLessThanOrEqual(button.right);
  expect(button.right).toBeLessThanOrEqual(layout.rect('panel').right);
});

it('shortens the change count before the Commit button in a narrow card', async () => {
  const { lightTheme } = await import('@/theme');
  const { ScmCommitComposerCard } = await import('./ScmCommitComposerCard');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const card = (summary: boolean) => (
    <View style={{ width: 242 }}>
      <ScmCommitComposerCard theme={lightTheme} commitActionLabel="Commit"
        draftMessage="" onDraftMessageChange={() => {}} busy={false} status={null}
        selectionSummary={summary ? { fileCount: 1234, linesAdded: 123456, linesRemoved: 123456 } : null}
        commitAllowed commitBlockedMessage={null} onCommitFromMessage={() => {}} />
    </View>
  );
  const buttonWidth = async () => (await measureWebLayout(host!, { viewport: { width: 400, height: 400 }, texts: [] })).rect('scm-commit-submit').width;
  await act(async () => root!.render(card(false)));
  const whole = await buttonWidth();
  await act(async () => root!.render(card(true)));
  expect(await buttonWidth()).toBeCloseTo(whole, 0);
});
