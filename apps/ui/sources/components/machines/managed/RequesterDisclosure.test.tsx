import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64StoredJsonContentEnvelope, decodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { ServerFetch } from '@/sync/http/client';
import { requesterMachineNoticeKey, wasToldOfRequesterMachineUse } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const opened = vi.fn();
let home = '';
beforeEach(async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Disclosure', serverUrl: 'https://disclosure.test', accountId: 'alice', currentAccount: true });
  home = serverId;
  await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
  opened.mockClear();
  vi.stubGlobal('open', opened);
});
afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

const { RequesterDisclosureContent } = await import('./RequesterDisclosure');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');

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
    const unnamed = formatRequesterDisclosureCopy({ owner: null, machine: 'NODE4-5-40-40', signIn: 'full' });
    expect(unnamed.title).toBe(t('machineRequester.runsOnSomeoneElses', { machine: 'NODE4-5-40-40' }));
    expect(`${unnamed.title} ${unnamed.description}`).not.toContain(t('shareSheet.person'));
  });
});

describe('the first-use notice beside a page that shows the disclosure', () => {
  const machineKey = { serverIdentityId: 'srv-home', machineId: 'machine-1' };
  const present = async () => (await import('./requesterDisclosureNotice')).presentRequesterMachineNotice({ serverId: 'home', ...machineKey });
  const notices = async () => (await import('@/components/sessions/presentation/presentationNotices')).readPresentationNotices().length;
  const page = (active: boolean, machineId = machineKey.machineId) => <PluginSurfaceFocusEligibilityProvider active={active}>
    <RequesterDisclosureContent model={{ owner: 'Alice', machine: 'devbox', signIn: 'full', machineKey: { ...machineKey, machineId } }} />
  </PluginSurfaceFocusEligibilityProvider>;
  afterEach(async () => { (await import('@/components/sessions/presentation/presentationNotices')).retirePresentationNotice(); });

  // Visual Check row 148: on a phone the notice covered the page's note saying the same.
  it('takes back a notice already up once the page says it, and stays away while it does', async () => {
    await act(present);
    expect(await notices()).toBe(1);
    const screen = await renderScreen(page(true));
    expect(await notices()).toBe(0);
    await act(present);
    expect(await notices()).toBe(0);
    await screen.unmount();
    await act(present);
    expect(await notices()).toBe(1);
  });

  it.each([['a hidden page', false, 'machine-1'], ['another Machine', true, 'machine-2']] as const)('keeps the notice beside %s', async (_name, active, machineId) => {
    await renderScreen(page(active, machineId));
    await act(present);
    expect(await notices()).toBe(1);
  });
});

describe('the notice about AI accounts that go along', () => {
  const said = async (accountNames?: readonly string[]) => {
    const { presentRequesterMachineNotice } = await import('./requesterDisclosureNotice');
    const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    await act(async () => presentRequesterMachineNotice({ serverId: 'home', serverIdentityId: 'srv-home', machineId: 'machine-1', ...(accountNames ? { accountNames } : {}) }));
    const [notice, ...others] = readPresentationNotices();
    expect(others).toEqual([]);
    await act(async () => retirePresentationNotice());
    return notice!;
  };

  it('names one, two or many accounts before the sentence about the machine, and asks nothing', async () => {
    const { t } = await import('@/text');
    const plain = await said();
    for (const [names, listed] of [
      [['Claude Work'], 'Claude Work'],
      [['Claude Work', 'OpenAI Personal'], 'Claude Work and OpenAI Personal'],
      [['Claude Work', 'OpenAI Personal', 'Gemini Home'], 'Claude Work, OpenAI Personal, and Gemini Home'],
    ] as const) {
      const notice = await said(names);
      const accounts = t('machineRequester.accountsGoAlong', { accounts: listed, count: names.length });
      expect(accounts).toContain(listed);
      expect(notice.message).toBe(plain.message.replace('\n', `\n${accounts} `));
      expect(notice.action).toBeUndefined();
    }
    expect(await said([])).toMatchObject({ message: plain.message });
  });

  // One start lends the accounts and then tells of the sign-in: the second telling took the names off the screen.
  it('keeps the named accounts when the same start then tells of the sign-in, and tells plainly again after it was closed', async () => {
    const { t } = await import('@/text');
    const { presentRequesterMachineNotice } = await import('./requesterDisclosureNotice');
    const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const machine = { serverId: 'home', serverIdentityId: 'srv-home', machineId: 'machine-1' };
    const names = t('machineRequester.accountsGoAlong', { accounts: 'Claude Work', count: 1 });
    await act(async () => presentRequesterMachineNotice({ ...machine, accountNames: ['Claude Work'] }));
    await act(async () => presentRequesterMachineNotice({ ...machine, sendsSignIn: true }));
    expect(readPresentationNotices().map(notice => notice.message)).toEqual([expect.stringContaining(names)]);
    await act(async () => retirePresentationNotice());
    await act(async () => presentRequesterMachineNotice({ ...machine, sendsSignIn: true }));
    expect(readPresentationNotices().map(notice => notice.message)).toEqual([expect.not.stringContaining(names)]);
    await act(async () => retirePresentationNotice());
  });
});

describe('the first-use notice and the access the person has now', () => {
  const machineId = 'sharedbox';
  const share = (accessClass: 'full' | 'restricted' | null) => act(async () => storage.getState().applyMachines(
    accessClass ? [createMachineFixture({ id: machineId, accessClass, metadata: { host: 'studio', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h', homeDir: '/h' } })] : [], true, { sourceServerId: home }));
  const said = async () => (await import('@/components/sessions/presentation/presentationNotices')).readPresentationNotices().map(({ message }) => message);
  /** The Home's record of an Agent's use, which this App claims and tells. */
  const observe = async (value: unknown) => {
    const { observeRequesterMachineNotices } = await import('@/sync/ops/account/requesterMachineNotice');
    const key = requesterMachineNoticeKey(machineId);
    const row = { key, value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: value }), version: 1 };
    const request: ServerFetch = async (path, init) => {
      const { pathname } = new URL(path, 'https://disclosure.test');
      if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (pathname !== '/v1/kv') return Response.json({}, { status: 404 });
      if (init?.method !== 'POST') return Response.json({ items: [{ ...row }] });
      row.value = JSON.parse(String(init.body)).mutations[0].value;
      row.version += 1;
      return Response.json({ success: true, results: [{ key, version: row.version }] });
    };
    const stop = observeRequesterMachineNotices({ serverId: home, serverIdentityId: home, credentials: { token: createAccountTokenForTests('alice') }, request,
      accountLifetime: { scope: { serverId: home, accountId: 'alice' }, isCurrent: () => true, isReleased: () => false, onRetire: () => ({ dispose: () => {} }) },
      resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }) });
    return { stop, told: () => (decodeBase64StoredJsonContentEnvelope(row.value) as { v: unknown }).v };
  };
  afterEach(async () => { (await import('@/components/sessions/presentation/presentationNotices')).retirePresentationNotice(); });

  it('stops telling of a stored sign-in once the owner restricts them, and goes when the share does', async () => {
    const { t } = await import('@/text');
    await share('full');
    const { stop, told } = await observe({});
    await vi.waitFor(async () => expect(await said()).toEqual([expect.stringContaining(t('machineRequester.toldOnce'))]));
    expect(told()).toBe(true);
    await share('restricted');
    expect(await said()).toEqual([expect.stringContaining(t('machines.sharing.accessClass.scopedStartNoSignIn'))]);
    expect((await said())[0]).not.toContain(t('machineRequester.toldOnce'));
    await share('full');
    expect(await said()).toEqual([expect.stringContaining(t('machineRequester.toldOnce'))]);
    await share(null);
    expect(await said()).toEqual([]);
    // One the person closed doesn't come back with the next change.
    await share('restricted');
    expect(await said()).toEqual([]);
    stop();
  });

  it('tells a use under Full access that they read after it was restricted without the sign-in, so a later one is still news', async () => {
    const { t } = await import('@/text');
    await share(null);
    const { stop: stopEarly } = await observe({});
    // Told before the App has read the Machine, it names the Machine and the access as soon as it has.
    await vi.waitFor(async () => expect(await said()).toEqual([expect.stringContaining(machineId)]));
    await share('restricted');
    expect((await said())[0]).toContain('studio');
    expect((await said())[0]).toContain(t('machines.sharing.accessClass.scopedStartNoSignIn'));
    stopEarly();
    (await import('@/components/sessions/presentation/presentationNotices')).retirePresentationNotice();
    const { stop, told } = await observe({});
    await vi.waitFor(async () => expect(await said()).toEqual([expect.stringContaining(t('machines.sharing.accessClass.scopedStartNoSignIn'))]));
    expect(wasToldOfRequesterMachineUse(told(), false)).toBe(true);
    expect(wasToldOfRequesterMachineUse(told(), true)).toBe(false);
    stop();
  });

  it('keeps the accounts that went along when the access changes', async () => {
    const { t } = await import('@/text');
    await share('full');
    const { presentRequesterMachineNotice } = await import('./requesterDisclosureNotice');
    await act(async () => presentRequesterMachineNotice({ serverId: home, serverIdentityId: home, machineId, accountNames: ['Claude Work'] }));
    await share('restricted');
    const [message] = await said();
    expect(message).toContain(t('machineRequester.accountsGoAlong', { accounts: 'Claude Work', count: 1 }));
    expect(message).toContain(t('machines.sharing.accessClass.scopedStartNoSignIn'));
    expect(message).not.toContain(t('machineRequester.toldOnce'));
  });
});
