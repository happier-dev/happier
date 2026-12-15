import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const opened = vi.fn();
beforeEach(async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Disclosure', serverUrl: 'https://disclosure.test', accountId: 'alice', currentAccount: true });
  await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
  opened.mockClear();
  vi.stubGlobal('open', opened);
});
afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

const { RequesterDisclosureContent } = await import('./RequesterDisclosure');

describe('RequesterDisclosureContent', () => {
  it.each([undefined, 'run'] as const)('links every requester disclosure to the shared-machines help page (retention %s)', async (retention) => {
    const screen = await renderScreen(<RequesterDisclosureContent model={{ owner: 'Alice', machine: 'devbox', signIn: 'full',
      ...(retention ? { retention } : {}) }} />);
    expect(screen.getTextContent()).toContain('How shared machines work');
    const link = screen.tree.root.findAll((node) => node.props.accessibilityRole === 'link'
      && typeof node.props.onPress === 'function')[0];
    expect(link).toBeDefined();
    await act(async () => { link!.props.onPress(); });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith(
      'https://docs.happier.dev/accounts/session-sharing', '_blank', 'noopener,noreferrer',
    ));
  });
});

describe('formatRequesterDisclosureCopy', () => {
  it('names the owner when known and says someone else’s Machine when the owner has no display name', async () => {
    const { formatRequesterDisclosureCopy } = await import('./requesterDisclosureNotice');
    const { t } = await import('@/text');
    expect(formatRequesterDisclosureCopy({ owner: 'Alice', machine: 'devbox', signIn: 'full' }).title)
      .toBe(t('machineRequester.runsOn', { owner: 'Alice', machine: 'devbox' }));
    const unnamed = formatRequesterDisclosureCopy({ owner: null, machine: 'NLDW4-5-40-40', signIn: 'full' });
    expect(unnamed.title).toBe(t('machineRequester.runsOnSomeoneElses', { machine: 'NLDW4-5-40-40' }));
    expect(`${unnamed.title} ${unnamed.description}`).not.toContain(t('shareSheet.person'));
  });
});
