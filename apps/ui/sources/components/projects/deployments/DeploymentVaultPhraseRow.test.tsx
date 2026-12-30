// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentVaultRecoveryResultV1Schema, type DeploymentVaultRecoveryRequestV1, type DeploymentVaultRecoveryResultV1 } from '@happier-dev/protocol/deployments/deploymentVaultRecoveryV1';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/socketRpc';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const modal = vi.hoisted(() => ({ show: vi.fn(() => 'phrase'), alert: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);
const transport = vi.hoisted(() => ({ call: vi.fn() }));
// The Machine is the substituted boundary; the Account mode, scope and result parsing stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => transport.call(request)));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { t } = await import('@/text');
const { Item } = await import('@/components/ui/lists/Item');
const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');
const { DeploymentVaultPhraseRow } = await import('./DeploymentVaultPhraseRow');
afterEach(() => { standardCleanup(); modal.show.mockClear(); modal.alert.mockClear(); transport.call.mockReset(); vi.restoreAllMocks(); });

const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
const accountSecret = new Uint8Array(32).fill(7);
const PHRASE = `happier-vault-v1:${'Ab3_'.repeat(10)}xyz`;
const configuration = (destinationRef: { pluginId: string; localId: string }) => DeploymentBackupConfigurationV1Schema.parse({
  configRevision: 1, destinationRef, occurrenceId: 'vault', config: {}, credentialBindings: [],
  sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
  ownership: { environmentId: 'environment', prefix: '' }, retention: { kind: 'keepEverything' } });

async function openRow(mode: 'plain' | 'e2ee', answer: (intent: string, payload: DeploymentVaultRecoveryRequestV1) => DeploymentVaultRecoveryResultV1 | Promise<DeploymentVaultRecoveryResultV1>, ref = BACKUP_VAULT_DESTINATION_REF_V1) {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Vault', serverUrl: 'https://vault-phrase.test', accountId, currentAccount: true,
    ...(mode === 'e2ee' ? { accountEncryptionMode: mode,
      credentials: { token: createAccountTokenForTests(accountId), secret: encodeBase64(accountSecret) } } : {}) });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const calls: Array<{ intent: string; encrypted: boolean }> = [];
  transport.call.mockImplementation(async (request: { method: string; machineId: string; payload: DeploymentVaultRecoveryRequestV1; onContentMode?: unknown }) => {
    expect(request).toMatchObject({ method: RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY, machineId: 'backup-machine', accountId });
    calls.push({ intent: request.payload.intent, encrypted: request.onContentMode !== undefined });
    return answer(request.payload.intent, request.payload);
  });
  const screen = await renderScreen(<DeploymentVaultPhraseRow configuration={configuration(ref)} machineId="backup-machine"
    machineName="Studio" lifetime={account.accountLifetime} presented testID="backups" />);
  return { screen, calls, row: (id: string) => screen.findAllByType(Item).find(item => item.props.testID === `backups.${id}`),
    close: async () => { await screen.unmount(); account.dispose(); } };
}

it('shows the phrase in its dialog only, and goes away once the person says they saved it', async () => {
  const written: unknown[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => { written.push(args); });
  // Load the daemon sources at the transport boundary so the App's typecheck does not resolve CLI aliases.
  const daemonHandlerModule = '../../../../../cli/src/api/machine/rpcHandlers.vaultRecovery.ts';
  const daemonCustodyModule = '../../../../../cli/src/deployments/backups/vaultRepositoryPassword.ts';
  const { registerMachineVaultRecoveryRpcHandler } = await import(/* @vite-ignore */ daemonHandlerModule);
  const { createVaultRepositoryPasswordCustody } = await import(/* @vite-ignore */ daemonCustodyModule);
  type RpcHandler = (payload: DeploymentVaultRecoveryRequestV1, context: {
    signal: AbortSignal;
    contentMode: 'e2ee';
    machineAdmission: SocketRpcMachineAdmissionContextV1;
  }) => Promise<unknown>;
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-vault-phrase-app-'));
  let closeRow: (() => Promise<void>) | undefined;
  try {
    const custody = createVaultRepositoryPasswordCustody({ homeDir, keyFile: join(homeDir, 'device-local-key.json') });
    await custody.readOrCreate(accountId);
    const phrase = `happier-vault-v1:${await custody.read(accountId)}`;
    const machineId = 'backup-machine';
    let handler: RpcHandler | undefined;
    registerMachineVaultRecoveryRpcHandler({
      rpcHandlerManager: { registerHandler: (_method: string, registered: RpcHandler) => { handler = registered; } },
      machineId, installedCredentials: { token: createAccountTokenForTests(accountId), encryption: { type: 'legacy', secret: accountSecret } },
      getCustody: () => custody, verifyRepository: async () => 'verified',
    });
    const proofIntents: string[] = [];
    const { screen, calls, row, close } = await openRow('e2ee', async (intent, payload) => {
      if ('accountKeyProof' in payload) proofIntents.push(intent);
      return DeploymentVaultRecoveryResultV1Schema.parse(await handler!(payload, {
        signal: new AbortController().signal, contentMode: 'e2ee',
        machineAdmission: { machineId, actorAccountId: accountId, custodianAccountId: accountId,
          installationId: 'installation', role: 'manage', encryptionMode: 'e2ee' },
      }));
    });
    closeRow = close;
    await vi.waitFor(() => expect(row('vaultPhrase')?.props.subtitle).toBe(t('projects.deployments.settingsSections.vaultPhraseWarning')));
    await screen.pressByTestIdAsync('backups.vaultPhrase.export');
    await vi.waitFor(() => expect(modal.show).toHaveBeenCalledOnce());
    const shown = (modal.show.mock.calls as unknown as Array<[{ component: unknown; props: React.ComponentProps<typeof SecretKeyBackupModal> }]>)[0]![0];
    expect(shown.component).toBe(SecretKeyBackupModal);
    // Closing the dialog by accident marks nothing: only "I saved it" does.
    expect(calls.map(call => call.intent)).toEqual(['status', 'show']);
    expect(calls.every(call => call.encrypted)).toBe(true);

    let footer: React.ReactNode = null;
    const dialog = await renderScreen(<SecretKeyBackupModal {...shown.props} onClose={() => {}}
      setChrome={chrome => { footer = chrome?.kind === 'card' ? chrome.footer : null; }} />);
    expect(dialog.getTextContent()).not.toContain(phrase);
    await act(async () => { dialog.root.findAll(node => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function')[0]!.props.onPress(); });
    expect(dialog.getTextContent()).toContain(phrase);
    const actions = await renderScreen(<>{footer}</>);
    await actions.pressByTestIdAsync('recovery-key-saved');
    await actions.unmount();
    await dialog.unmount();
    await vi.waitFor(() => expect(row('vaultPhrase')).toBeUndefined());

    // Nothing outside the closed dialog holds it: no store, no browser storage, no request to the Home, no console line.
    const { storage } = await import('@/sync/domains/state/storageStore');
    const kept = JSON.stringify({ state: storage.getState(), local: { ...localStorage }, session: { ...sessionStorage },
      requests: homes.requests, written, text: screen.getTextContent() });
    expect(kept).not.toContain(phrase);
    expect(modal.alert).not.toHaveBeenCalled();
    expect(proofIntents).toEqual(['show', 'saved']);
    expect(await custody.readRecoveryState(accountId)).toBe('saved');
  } finally {
    await closeRow?.();
    await rm(homeDir, { recursive: true, force: true });
  }
});

it('retries an unavailable status on the same Machine and restores the recovery reminder', async () => {
  let available = false;
  const { screen, row, close } = await openRow('plain', () => available
    ? { kind: 'status', phrase: 'notSaved', showable: false } : { kind: 'refused', reason: 'access_removed' });
  try {
    await vi.waitFor(() => expect(screen.findByTestId('backups.vaultPhrase.retry')).not.toBeNull());
    available = true;
    await screen.pressByTestIdAsync('backups.vaultPhrase.retry');
    await vi.waitFor(() => expect(row('vaultPhrase.command')).toBeDefined());
    expect(screen.findByTestId('backups.vaultPhrase.retry')).toBeNull();
  } finally { await close(); }
});

it('names the terminal command instead of the button where a Plain Account can not be shown the phrase', async () => {
  const { screen, calls, row, close } = await openRow('plain', () => ({ kind: 'status', phrase: 'notSaved', showable: false }));
  try {
    await vi.waitFor(() => expect(row('vaultPhrase.command')?.props).toMatchObject({
      title: 'happier auth vault-recovery export', copy: 'happier auth vault-recovery export' }));
    expect(row('vaultPhrase')?.props.subtitle).toContain(t('projects.deployments.settingsSections.vaultPhraseElsewhere', { machine: 'Studio' }));
    expect(screen.findByTestId('backups.vaultPhrase.export')).toBeNull();
    expect(calls).toEqual([{ intent: 'status', encrypted: false }]);
  } finally { await close(); }
});

it('says the phrase could not be read without quoting the failure', async () => {
  const { screen, row, close } = await openRow('plain', intent => {
    if (intent === 'show') throw new Error(`could not open ${PHRASE}`);
    return { kind: 'status', phrase: 'notSaved', showable: true };
  });
  try {
    await vi.waitFor(() => expect(row('vaultPhrase')).toBeDefined());
    await screen.pressByTestIdAsync('backups.vaultPhrase.export');
    await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledWith(t('common.error'),
      t('projects.deployments.settingsSections.vaultPhraseFailed', { machine: 'Studio' })));
    expect(modal.show).not.toHaveBeenCalled();
  } finally { await close(); }
});

it('names the backup and the import when the computer holds no phrase that opens the Vault', async () => {
  const { screen, row, close } = await openRow('e2ee', intent => intent === 'show'
    ? { kind: 'refused', reason: 'phrase_unavailable' } : { kind: 'status', phrase: 'notSaved', showable: true });
  try {
    await vi.waitFor(() => expect(row('vaultPhrase')).toBeDefined());
    await screen.pressByTestIdAsync('backups.vaultPhrase.export');
    await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledOnce());
    const message = String((modal.alert.mock.calls as unknown as string[][])[0]![1]);
    expect(message).toContain('happier auth vault-recovery import');
    expect(message).toContain('Studio');
    expect(modal.show).not.toHaveBeenCalled();
  } finally { await close(); }
});

it.each(['none', 'saved'] as const)('stays quiet when the phrase is %s', async phrase => {
  const { calls, row, close } = await openRow('plain', () => ({ kind: 'status', phrase, showable: true }));
  try {
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {});
    expect(row('vaultPhrase')).toBeUndefined();
  } finally { await close(); }
});

it('asks nothing for another destination', async () => {
  const { calls, close } = await openRow('plain', () => ({ kind: 'status', phrase: 'notSaved', showable: true }),
    { ...BACKUP_VAULT_DESTINATION_REF_V1, localId: 's3' } as never);
  try { await act(async () => {}); expect(calls).toEqual([]); } finally { await close(); }
});
