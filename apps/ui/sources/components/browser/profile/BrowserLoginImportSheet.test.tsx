import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import {
  BrowserCookieApplyV1Schema,
  BrowserCookieSourceReadV1Schema,
} from '@happier-dev/protocol/browser/profile/v1';

import {
  createDeferred,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  type HomeDomainAnswer,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { CustomModalChromeConfig } from '@/modal/types';
import type { SelectionListFilter } from '@/components/ui/selectionList';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({ storage: 'real' });
// Metro's deferred module loader is the boundary; Action admission, the import owner and its runner stay real.
vi.mock(
  '@/sync/ops/actions/frontDoorRuntimeActionExecutor',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')
      >();
    const { createFrontDoorActionExecuteForVitest } =
      await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return {
      ...original,
      createFrontDoorActionExecute:
        createFrontDoorActionExecuteForVitest(original),
    };
  },
);
// The daemon is reached over the Machine RPC transport; that socket hop is the genuine boundary here.
type MachineCall = Readonly<{
  machineId: string;
  method: string;
  payload: unknown;
  signal?: AbortSignal;
}>;
const machine = vi.hoisted(() => ({
  calls: [] as MachineCall[],
  answer: (_call: MachineCall): Promise<unknown> => Promise.resolve(null),
}));
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () => (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(
    async (call: MachineCall) => {
      machine.calls.push(call);
      return machine.answer(call);
    },
  ),
);

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
// Load the real app after its transport boundaries, before timed sheet interactions.
await loadSyncSingletonForTests();
const { BrowserLoginImportSheet } = await import('./BrowserLoginImportSheet');

afterEach(async () => {
  await standardCleanup();
  machine.calls.length = 0;
  await home.reset();
});

const sources = {
  sources: [
    { browser: 'chromium', profileId: 'Default', label: 'Chrome · Default' },
  ],
  unsupported: [],
};
const cookie = {
  name: 'session',
  value: 'disposable',
  domain: '.github.com',
  path: '/',
  secure: true,
  httpOnly: true,
};

async function mountSheet(options: Readonly<{
  machines?: readonly Machine[];
  setChrome?: (chrome: CustomModalChromeConfig | null) => void;
  passkeyCatalog?: HomeDomainAnswer;
  identity?: string;
  destinationAccountId?: string;
  site?: string;
}> = {}) {
  await loadSyncSingletonForTests();
  installHomeGovernanceBoundaries(home);
  const serverId = await home.addHome({
    name: 'Import Home',
    serverUrl: `https://${options.identity ?? 'login-import'}.test`,
    serverIdentityId: options.identity ? `srv_${options.identity}` : 'srv_login_import',
    accountId: 'owner',
    currentAccount: true,
  });
  if (options.passkeyCatalog) {
    home.answer(serverId, 'GET /v1/account/saved-secrets/resources', options.passkeyCatalog);
  }
  const { resolveServerProfileScopeIdForIdentifier } =
    await import('@/sync/domains/server/serverProfiles');
  const scopedServerId = resolveServerProfileScopeIdForIdentifier(serverId);
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
  const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  const scope = { serverId: scopedServerId, accountId: 'owner' };
  storage.setState({ profileScope: scope, settingsScope: scope });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  if (options.machines)
    await publishMachineInventoryForTest(
      { serverId: scopedServerId, accountId: 'owner' },
      options.machines,
    );
  const onClose = vi.fn();
  const onImported = vi.fn();
  const screen = await renderScreen(
    <BrowserLoginImportSheet
      onClose={onClose}
      onImported={onImported}
      {...(options.setChrome ? { setChrome: options.setChrome } : {})}
      destination={{
        serverId: scopedServerId,
        accountId: options.destinationAccountId ?? 'owner',
        machineId: 'machine-a',
        browserSessionId: 'session-a',
        viewId: 'view-a',
        profileId: 'profile-a',
        profileName: 'CREDUI3 profile',
        ...(options.site ? { site: options.site } : {}),
      }}
    />,
  );
  await vi.waitFor(() =>
    expect(
      screen.findByTestId('browser-login-import:source:chromium:Default'),
    ).toBeTruthy(),
  );
  return { screen, onClose, onImported, scope };
}

describe('BrowserLoginImportSheet', () => {
  it('distinguishes a pending passkey list from a Home refusal and a successful retry', async () => {
    machine.answer = async () => sources;
    const held = createDeferred<void>();
    const passkey = SavedSecretCatalogEntryV1Schema.parse({
      ref: formatSharedSavedSecretRefV1('preview-passkey'),
      source: 'shared_resource', relationship: 'owner', name: 'Preview passkey', kind: 'other',
      storage: { kind: 'passkey' }, encryptionMode: 'plain', ownerAccountId: 'owner',
      revision: 1, materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    });
    let catalogReads = 0;
    const { screen } = await mountSheet({
      identity: 'login-import-passkey-status',
      passkeyCatalog: { select: () => {
        catalogReads++;
        return catalogReads === 1
          ? { status: 403, body: { error: 'forbidden' }, respondAfter: held.promise }
          : { body: { resources: [passkey] } };
      } },
    });
    try {
      await vi.waitFor(() => expect(catalogReads).toBe(1));
      await screen.pressByTestIdAsync('browser-login-import:kind:passkeys');
      expect.soft(screen.findByTestId('browser-login-import:passkeys-loading')).toBeTruthy();
      expect.soft(screen.findByTestId('browser-login-import:passkeys-empty')).toBeFalsy();

      await act(async () => held.resolve());
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
      expect(screen.findByTestId('browser-login-import:passkeys-empty')).toBeFalsy();
      await screen.pressByTestIdAsync('browser-login-import:passkeys-retry');

      await vi.waitFor(() => expect(screen.getTextContent()).toContain(passkey.name));
      expect(screen.findByTestId('browser-login-import:passkeys-empty')).toBeFalsy();
      expect(screen.getTextContent()).not.toContain(t('errors.permissionDenied'));
      expect(catalogReads).toBe(2);
    } finally {
      held.resolve();
      await screen.unmount();
    }
  });

  it('shows an empty passkey list after a successful Home response with no keys', async () => {
    machine.answer = async () => sources;
    const { getSavedSecretCatalogSnapshot } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
    const { screen, scope } = await mountSheet({
      identity: 'login-import-passkey-empty',
      passkeyCatalog: { body: { resources: [] } },
    });
    try {
      await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)?.status).toBe('ready'));
      await screen.pressByTestIdAsync('browser-login-import:kind:passkeys');
      expect(screen.findByTestId('browser-login-import:passkeys-empty')).toBeTruthy();
      expect(screen.findByTestId('browser-login-import:passkeys-loading')).toBeFalsy();
      expect(screen.findByTestId('browser-login-import:passkeys-retry')).toBeFalsy();
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the selected source presence current through offline and missing inventory', async () => {
    machine.answer = async () => sources;
    const source = createMachineFixture({ id: 'machine-a', kind: 'persistent', active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
    const other = createMachineFixture({ id: 'machine-b', active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
    const { screen, scope } = await mountSheet({ machines: [source, other] });
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const chip = () => screen.findByType(SelectionListFilterChip).props.filter as SelectionListFilter;
    expect(chip().presence).toBe('online');
    await act(async () => {
      await publishMachineInventoryForTest(scope, [{ ...source, active: false, activeAt: source.activeAt + 1 }, other]);
      await flushHookEffects();
    });
    expect(chip().selectedId).toBe('machine-a');
    expect(chip().presence).toBe('offline');
    await act(async () => { await publishMachineInventoryForTest(scope, [other]); await flushHookEffects(); });
    expect(chip().selectedId).toBe('machine-a');
    expect(chip().presence).toBeUndefined();
    await act(async () => { await publishMachineInventoryForTest(scope, [{ ...source, activeAt: source.activeAt + 2 }, other]); await flushHookEffects(); });
    expect(chip().presence).toBe('online');
  });

  it('lets the person switch back when the selected source leaves the inventory', async () => {
    machine.answer = async () => sources;
    const destination = createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now() });
    const other = createMachineFixture({ id: 'machine-b', active: true, activeAt: Date.now() });
    const { screen, scope } = await mountSheet({ machines: [destination, other] });
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const chip = () => screen.findByType(SelectionListFilterChip).props.filter as SelectionListFilter;
    await act(async () => { chip().onChange?.(other.id); });
    await vi.waitFor(() => expect(machine.calls.filter(call => call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES).at(-1)?.machineId).toBe(other.id));
    const selectedLabel = chip().valueLabel;
    await screen.pressByTestIdAsync('browser-login-import:kind:passkeys');
    expect(screen.findByTestId('browser-login-import:source-machine')).toBeNull();
    await act(async () => { await publishMachineInventoryForTest(scope, [destination]); });
    await screen.pressByTestIdAsync('browser-login-import:kind:cookies');
    expect(screen.findByTestId('browser-login-import:source-machine')).toBeTruthy();
    expect(chip().valueLabel).toBe(selectedLabel);
    expect(chip().selectedId).toBe(other.id);
    expect(chip().options?.map(option => option.id)).toEqual([destination.id]);
    await act(async () => { chip().onChange?.(destination.id); });
    await vi.waitFor(() => expect(machine.calls.filter(call => call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES).at(-1)?.machineId).toBe(destination.id));
    expect(screen.findByTestId('browser-login-import:source-machine')).toBeNull();
  });

  it('chooses the source Machine from one chip that tells same-named Machines apart', async () => {
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES)
        return sources;
      throw new Error(`unexpected ${call.method}`);
    };
    const named = (id: string, host: string) =>
      createMachineFixture({
        id,
        activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, host },
      });
    const { screen } = await mountSheet({
      machines: [
        named('machine-a', 'studio'),
        named('machine-b0001', 'build-box'),
        named('machine-c0002', 'build-box'),
      ],
    });
    // One chooser in the From section, not one row per Machine.
    expect(screen.findByTestId('browser-login-import:machine:machine-b0001')).toBeFalsy();
    expect(screen.findByTestId('browser-login-import:source-machine')).toBeTruthy();
    // The chooser's popover is the shared chip's own (a window-bound Popover); this reads its choices.
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList');
    const chip = screen.findByType(SelectionListFilterChip).props.filter as SelectionListFilter;
    const label = (id: string) => chip.options?.find((option) => option.id === id)?.label;
    expect(chip.options?.map((option) => option.id)).toEqual(['machine-a', 'machine-b0001', 'machine-c0002']);
    expect(label('machine-b0001')).not.toEqual(label('machine-c0002'));
    expect(chip.selectedId).toBe('machine-a');
    await act(async () => {
        chip.onChange?.('machine-c0002');
    });
    await vi.waitFor(() =>
      expect(
        machine.calls.filter((call) => call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES)
          .map((call) => call.machineId),
      ).toEqual(['machine-a', 'machine-c0002']),
    );
  });

  it('puts its purpose in the subtitle and Cancel/Import in the card footer', async () => {
    machine.answer = async () => sources;
    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const { screen } = await mountSheet({ setChrome });
    const chrome = setChrome.mock.calls.at(-1)?.[0];
    expect(chrome).toMatchObject({ kind: 'card', subtitle: t('browserShell.loginImport.purpose') });
    // The body no longer carries the actions; the footer stays in view while the body scrolls.
    expect(screen.findByTestId('browser-login-import:import')).toBeFalsy();
    expect(screen.getTextContent()).not.toContain(t('browserShell.loginImport.purpose'));
    const footer = await renderScreen(<>{chrome && 'footer' in chrome ? chrome.footer : null}</>);
    expect(footer.findByTestId('browser-login-import:import')).toBeTruthy();
    expect(footer.findByTestId('browser-login-import:cancel')).toBeTruthy();
  });

  it('takes the promise of signed-in pages away when the import failed', async () => {
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES) return sources;
      return { status: 'unavailable', code: 'source_locked' };
    };
    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const { screen } = await mountSheet({ identity: 'login-import-failed', setChrome, site: 'http://localhost:5173' });
    const opened = setChrome.mock.calls.at(-1)?.[0];
    const footer = await renderScreen(<>{opened && 'footer' in opened ? opened.footer : null}</>);
    await footer.pressByTestIdAsync('browser-login-import:import');
    await vi.waitFor(() => expect(screen.findByTestId('browser-login-import:outcome')).toBeTruthy());
    // The sheet keeps a part that isn't given, so only `null` removes the line.
    expect(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'card', subtitle: null });
  });

  it('imports cookies for the listed sites from the chosen profile and shows each record', async () => {
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES)
        return sources;
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ)
        return {
          status: 'ready',
          cookies: [cookie],
          skipped: [
            {
              domain: 'example.org',
              name: 'tracker',
              status: 'skipped',
              code: 'partition_unsupported',
            },
          ],
        };
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY) {
        const apply = BrowserCookieApplyV1Schema.parse(call.payload);
        return {
          status: 'completed',
          records: apply.cookies.map((c) => ({
            domain: c.domain,
            name: c.name,
            status: 'imported',
          })),
        };
      }
      throw new Error(`unexpected ${call.method}`);
    };
    const { screen, onImported } = await mountSheet();
    // Nothing is read from the source until the person names sites and confirms.
    expect(machine.calls.map((call) => call.method)).toEqual([
      RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES,
    ]);
    expect(
      screen.findByTestId('browser-login-import:import')?.props.disabled,
    ).toBe(true);
    screen.changeTextByTestId('browser-login-import:sites.item.0', 'github.com');
    await flushHookEffects();
    await screen.pressByTestIdAsync('browser-login-import:import');

    await vi.waitFor(() =>
      expect(screen.findByTestId('browser-login-import:result')).toBeTruthy(),
    );
    const read = machine.calls.find(
      (call) =>
        call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ,
    )!;
    expect(BrowserCookieSourceReadV1Schema.parse(read.payload)).toEqual({
      source: { browser: 'chromium', profileId: 'Default' },
      sites: ['https://github.com'],
    });
    expect(read.machineId).toBe('machine-a');
    expect(screen.findByTestId('browser-login-import:record:0')).toBeTruthy();
    expect(screen.findByTestId('browser-login-import:record:1')).toBeTruthy();
    expect(screen.findByTestId('browser-login-import:record:2')).toBeFalsy();
    // A skipped cause's next step is said once, in the section description above the rows.
    const nextStep = t('browserShell.loginImport.nextSteps.partition_unsupported');
    expect(screen.getTextContent().split(nextStep).length - 1).toBe(1);
    expect(onImported).toHaveBeenCalledOnce();
    // A completed import has nothing to retry.
    expect(screen.findByTestId('browser-login-import:back')).toBeFalsy();
  });

  it('shows the page\'s own site as a row that can be changed, and reads it over http', async () => {
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES) return sources;
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ) return { status: 'ready', cookies: [], skipped: [] };
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY) return { status: 'completed', records: [] };
      throw new Error(`unexpected ${call.method}`);
    };
    const { screen } = await mountSheet({ identity: 'login-import-site', site: 'http://localhost:5173' });
    expect(screen.findByTestId('browser-login-import:sites.item.0')).toBeNull();
    expect(screen.findByTestId('browser-login-import:sites.item.0.row')).toBeTruthy();
    expect(screen.getTextContent()).toContain('localhost:5173');
    expect(screen.getTextContent()).not.toContain('http://localhost');

    await screen.pressByTestIdAsync('browser-login-import:sites.item.0.row');
    screen.changeTextByTestId('browser-login-import:sites.item.0', 'localhost:4000');
    await flushHookEffects();
    await screen.pressByTestIdAsync('browser-login-import:sites.add');
    screen.changeTextByTestId('browser-login-import:sites.item.1', 'github.com');
    await flushHookEffects();
    // The one being typed is a field; the finished one above it reads as a row again.
    expect(screen.findByTestId('browser-login-import:sites.item.0.row')).toBeTruthy();
    expect(screen.findByTestId('browser-login-import:sites.item.1')).toBeTruthy();
    await screen.pressByTestIdAsync('browser-login-import:import');
    await vi.waitFor(() => expect(screen.findByTestId('browser-login-import:result')).toBeTruthy());
    const read = machine.calls.find((call) => call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ)!;
    expect(BrowserCookieSourceReadV1Schema.parse(read.payload).sites).toEqual(['http://localhost:4000', 'https://github.com']);
  });

  it('shows an Action refusal when the destination Account has changed', async () => {
    machine.answer = async () => sources;
    const { screen } = await mountSheet({ destinationAccountId: 'previous-owner' });
    screen.changeTextByTestId('browser-login-import:sites.item.0', 'github.com');
    await flushHookEffects();
    await screen.pressByTestIdAsync('browser-login-import:import');

    await vi.waitFor(() => expect(screen.findByTestId('browser-login-import:outcome')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('settings.writeContextChanged'));
    expect(screen.getTextContent()).not.toContain(t('browserShell.loginImport.codes.import_unknown'));
    expect(screen.findByTestId('browser-login-import:back')).toBeTruthy();
    expect(machine.calls.map((call) => call.method)).toEqual([RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES]);
  });

  it('shows an unknown outcome when the destination gives no readable final outcome', async () => {
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES) return sources;
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ) {
        return { status: 'ready', cookies: [cookie], skipped: [] };
      }
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY) {
        const { cookies } = BrowserCookieApplyV1Schema.parse(call.payload);
        return cookies.length > 0 ? null : { status: 'completed', records: [] };
      }
      throw new Error(`unexpected ${call.method}`);
    };
    const { screen } = await mountSheet();
    screen.changeTextByTestId('browser-login-import:sites.item.0', 'github.com');
    await flushHookEffects();
    await screen.pressByTestIdAsync('browser-login-import:import');

    await vi.waitFor(() => expect(screen.findByTestId('browser-login-import:outcome')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('browserShell.loginImport.codes.import_unknown'));
    expect(screen.findByTestId('browser-login-import:record:0')).toBeFalsy();
  });

  it('cancels an import in flight without claiming success', async () => {
    const held = createDeferred<unknown>();
    machine.answer = async (call) => {
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES)
        return sources;
      if (call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY)
        return held.promise;
      throw new Error(`unexpected ${call.method}`);
    };
    const { screen, onClose, onImported } = await mountSheet();
    screen.changeTextByTestId('browser-login-import:sites.item.0', 'github.com');
    await flushHookEffects();
    await screen.pressByTestIdAsync('browser-login-import:import');
    await vi.waitFor(() =>
      expect(
        machine.calls.some(
          (call) =>
            call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY,
        ),
      ).toBe(true),
    );
    await screen.pressByTestIdAsync('browser-login-import:cancel');
    held.resolve({ status: 'completed', records: [] });

    await vi.waitFor(() =>
      expect(screen.findByTestId('browser-login-import:result')).toBeTruthy(),
    );
    expect(screen.findByTestId('browser-login-import:outcome')).toBeTruthy();
    expect(screen.findByTestId('browser-login-import:record:0')).toBeFalsy();
    expect(screen.getTextContent()).toContain(t('browserShell.loginImport.canceledTitle'));
    // Cancel stops the import; it does not close the sheet or read the source.
    expect(onClose).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
    expect(
      machine.calls.some(
        (call) =>
          call.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ,
      ),
    ).toBe(false);
  });
});
