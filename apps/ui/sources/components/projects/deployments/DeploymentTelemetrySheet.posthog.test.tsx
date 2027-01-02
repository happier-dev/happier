import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { t } from '@/text';

import type { DeploymentPosthogReads } from './DeploymentPosthogProjectCard';
import type { DeploymentTelemetrySheetInput } from './DeploymentTelemetrySheet';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
afterEach(standardCleanup);

const { showDeploymentTelemetrySheet } = await import('./DeploymentTelemetrySheet');
const { Modal, ModalProvider } = await import('@/modal');
const { View } = await import('react-native');

const SHEET = 'project-deployments.telemetry';
const CARD = `${SHEET}.posthog`;
const lifetime = { scope: { serverId: 'home', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const service = { pluginId: 'posthog', localId: 'posthog' };
const nora = { service, accountId: 'nora' };
const studio = { service, accountId: 'studio' };
const ACCOUNTS = [{ account: nora, displayName: 'nora@example.test' }, { account: studio, displayName: 'studio@example.test' }];
const project = (id: string, name: string, account = nora) => ({ id, name, organization: 'Little Kiln', selection: { origin: 'https://us.posthog.com' as const, projectId: id, name, account } });
const shop = project('7', 'Shop');
const help = project('8', 'Help pages');
const unavailable: Projects = { status: 'unavailable', projects: [], failure: { class: 'action', code: 'posthog_unavailable', retryable: true } };

type Projects = Awaited<ReturnType<DeploymentPosthogReads['projects']>>;
const both: Projects = { status: 'ready', value: { projects: [shop, help], onlyProject: null } };
/** The Home and PostHog behind the card. */
function reads(accounts: readonly (typeof ACCOUNTS)[number][] = ACCOUNTS.slice(0, 1), projects: Projects = both) {
  return {
    accounts: vi.fn<DeploymentPosthogReads['accounts']>(async () => ({ status: 'ready', value: accounts })),
    projects: vi.fn<DeploymentPosthogReads['projects']>(async () => projects),
  };
}
const saved = (revision: number) => ({ ok: true as const, environmentId: 'production', revision, state: 'redeploy_required' as const });
const refused = { ok: false as const, error: 'machine_unavailable' as const };

type Set = DeploymentTelemetrySheetInput['setTelemetry'];
async function open(input: Readonly<{ reads: DeploymentPosthogReads; setTelemetry?: Set; chosen?: unknown; mayChange?: boolean; collector?: boolean }> & Partial<Pick<DeploymentTelemetrySheetInput, 'onSaved' | 'onRevisionChanged'>>) {
  const header = createDeploymentEnvironmentHeaderV1({ id: 'production' });
  const base = createDeploymentEnvironmentDetailV1({ environment: { ...header, capabilities: { ...header.capabilities, manageBindings: input.mayChange !== false } } });
  const detail = { ...base,
    environment: { ...base.environment, ...(input.collector ? { telemetryMachineId: 'collector' } : {}) },
    content: { ...base.content, ...(input.chosen ? { posthogProject: input.chosen } : {}) } };
  const screen = await renderScreen(<ModalProvider><View testID="host" /></ModalProvider>);
  await act(async () => {
    showDeploymentTelemetrySheet({ detail: detail as never, lifetime, environmentName: 'Production', setBindings: vi.fn(), posthogReads: input.reads,
      setTelemetry: input.setTelemetry ?? vi.fn<Set>(), onSaved: input.onSaved ?? vi.fn(), onRevisionChanged: input.onRevisionChanged });
  });
  await vi.waitFor(async () => { await act(async () => {}); if (!screen.findByTestId(`${SHEET}.cancel`)) throw new Error('The sheet is not open'); });
  const saveDisabled = () => screen.findByTestId(`${SHEET}.save`)!.props.disabled === true;
  const words = () => screen.getTextContent(screen.findByTestId(CARD)!);
  // A menu opens a frame after its press.
  const openField = async (field: 'account' | 'project') => {
    await screen.pressByTestIdAsync(`${CARD}.${field}.trigger`);
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
  };
  const choose = async (field: 'account' | 'project', id: string) => {
    if (!screen.findByTestId(`${CARD}.${field}.${id}`)) await openField(field);
    await screen.pressByTestIdAsync(`${CARD}.${field}.${id}`);
  };
  return { screen, saveDisabled, words, choose, openField, close: async () => { await act(async () => { Modal.hideAll(); }); await screen.unmount(); } };
}

describe('the PostHog project of an Environment', () => {
  it('asks PostHog only after an account was picked, saves the chosen project alone, and shows it when opened again', async () => {
    const from = reads(ACCOUNTS);
    const setTelemetry = vi.fn<Set>(async () => saved(2));
    const onSaved = vi.fn();
    const sheet = await open({ reads: from, setTelemetry, onSaved });
    try {
      expect(from.accounts).not.toHaveBeenCalled();
      await sheet.openField('account');
      expect(from.accounts).toHaveBeenCalledOnce();
      expect(from.projects).not.toHaveBeenCalled();
      await sheet.choose('account', 'studio');
      expect(from.projects.mock.calls.map(([, account]) => account)).toEqual([studio]);
      expect(sheet.saveDisabled()).toBe(true);
      await sheet.choose('project', '8');
      expect(sheet.saveDisabled()).toBe(false);
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry.mock.calls).toEqual([[{ posthogProject: help.selection }]]);
      expect(onSaved).toHaveBeenCalledOnce();
    } finally { await sheet.close(); }

    const again = reads(ACCOUNTS);
    const reopened = await open({ reads: again, chosen: { ...help.selection, account: studio, chooserAccountId: 'owner' } });
    try {
      await vi.waitFor(() => expect(reopened.words()).toContain('studio@example.test'));
      expect(reopened.words()).toContain('Help pages');
      expect(again.projects).not.toHaveBeenCalled();
    } finally { await reopened.close(); }
  });

  it('takes the only account and its only project at once', async () => {
    const setTelemetry = vi.fn<Set>(async () => saved(2));
    const sheet = await open({ reads: reads(undefined, { status: 'ready', value: { projects: [shop], onlyProject: shop } }), setTelemetry });
    try {
      await sheet.openField('account');
      expect(sheet.words()).toContain('nora@example.test');
      expect(sheet.words()).toContain('Shop');
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry.mock.calls).toEqual([[{ posthogProject: shop.selection }]]);
    } finally { await sheet.close(); }
  });

  it('says when PostHog does not answer, and asks again when told to', async () => {
    const from = reads();
    from.projects.mockResolvedValueOnce(unavailable);
    const sheet = await open({ reads: from });
    try {
      await sheet.openField('account');
      expect(sheet.words()).toContain(t('visitorVersions.posthogSilent'));
      expect(sheet.saveDisabled()).toBe(true);
      await sheet.screen.pressByTestIdAsync(`${CARD}.retry`);
      expect(sheet.words()).not.toContain(t('visitorVersions.posthogSilent'));
      await sheet.choose('project', '7');
      expect(sheet.saveDisabled()).toBe(false);
    } finally { await sheet.close(); }
  });

  it('removes the saved project with null', async () => {
    const setTelemetry = vi.fn<Set>(async () => saved(2));
    const sheet = await open({ reads: reads(), setTelemetry, chosen: { ...shop.selection, chooserAccountId: 'owner' } });
    try {
      await sheet.screen.pressByTestIdAsync(`${CARD}.remove`);
      expect(sheet.words()).not.toContain('Shop');
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry.mock.calls).toEqual([[{ posthogProject: null }]]);
    } finally { await sheet.close(); }
  });

  it('saves the rest first, names the project when only that fails, and sends it alone the next time', async () => {
    const setTelemetry = vi.fn<Set>().mockResolvedValueOnce(saved(5)).mockResolvedValueOnce(refused).mockResolvedValueOnce(saved(6));
    const onSaved = vi.fn();
    const onRevisionChanged = vi.fn();
    const sheet = await open({ reads: reads(undefined, { status: 'ready', value: { projects: [shop], onlyProject: shop } }), setTelemetry, onSaved, onRevisionChanged, collector: true });
    try {
      const exceptions = sheet.screen.findByTestId(`${SHEET}.exceptions`)!.findAll((node) => typeof node.props?.onValueChange === 'function').at(0)!;
      await act(async () => { exceptions.props.onValueChange(!exceptions.props.value); });
      await sheet.openField('account');
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry).toHaveBeenCalledTimes(2);
      expect(setTelemetry.mock.calls[0]![0]).not.toHaveProperty('posthogProject');
      expect(setTelemetry.mock.calls[1]).toEqual([{ posthogProject: shop.selection }, 5]);
      expect(sheet.screen.getTextContent()).toContain(t('visitorVersions.posthogNotSavedRest'));
      expect(sheet.words()).toContain('Shop');
      expect(onRevisionChanged).toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry.mock.calls.slice(2)).toEqual([[{ posthogProject: shop.selection }, 5]]);
      expect(onSaved).toHaveBeenCalledExactlyOnceWith(saved(6));
    } finally { await sheet.close(); }
  });

  it('shows who may only read the project and one way out', async () => {
    const from = reads();
    const sheet = await open({ reads: from, mayChange: false, chosen: { ...shop.selection, chooserAccountId: 'somebody-else' } });
    try {
      expect(sheet.words()).toContain('Shop');
      for (const id of [`${CARD}.account.trigger`, `${CARD}.change`, `${CARD}.remove`, `${SHEET}.save`]) expect(sheet.screen.findByTestId(id)).toBeNull();
      expect(sheet.screen.getTextContent(sheet.screen.findByTestId(`${SHEET}.cancel`)!)).toBe(t('common.close'));
      expect(from.accounts).not.toHaveBeenCalled();
    } finally { await sheet.close(); }
  });

  it('lets another person change the project, with accounts of their own', async () => {
    const from = reads(ACCOUNTS.slice(1), { status: 'ready', value: { projects: [help], onlyProject: help } });
    const setTelemetry = vi.fn<Set>(async () => saved(2));
    const sheet = await open({ reads: from, setTelemetry, chosen: { ...shop.selection, chooserAccountId: 'somebody-else' } });
    try {
      expect(sheet.words()).toContain('Shop');
      expect(sheet.screen.findByTestId(`${CARD}.remove`)).not.toBeNull();
      await sheet.screen.pressByTestIdAsync(`${CARD}.change`);
      expect(sheet.words()).toContain('studio@example.test');
      expect(sheet.words()).toContain('Help pages');
      await sheet.screen.pressByTestIdAsync(`${SHEET}.save`);
      expect(setTelemetry.mock.calls).toEqual([[{ posthogProject: help.selection }]]);
    } finally { await sheet.close(); }
  });

  it('offers to connect PostHog where the person has no account there', async () => {
    const sheet = await open({ reads: reads([]) });
    try {
      await sheet.openField('account');
      expect(sheet.screen.findByTestId(`${CARD}.connect`)).not.toBeNull();
      expect(sheet.words()).toContain(t('visitorVersions.posthogNoAccount'));
    } finally { await sheet.close(); }
  });
});
