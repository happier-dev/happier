import { hostname } from 'node:os';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { accountSettingsParse } from '@happier-dev/protocol';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as persistence from '@/persistence';
import { encodeBase64, encrypt } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { persistTerminalEnrollmentCredential } from '@/auth/persistTerminalEnrollmentCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { readSessionAttachFromFile } from '@/agent/runtime/sessionAttach';
import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import * as herdrRuntimeBinary from '@/integrations/herdr/runtimeBinary';
import type { CommandHandler } from '@/cli/commandRegistry';
import { RETIRED_SESSION_KEY_REASON } from '@/session/transport/encryption/sessionEncryptionContext';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { listSessions } from '@/session/services/listSessions';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { TerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { SessionActionSelectorRow } from '@/ui/ink/SessionActionSelector';

// The interactive selector is the terminal boundary: it records the rows it would draw and cancels.
const selector = vi.hoisted(() => ({ rows: [] as SessionActionSelectorRow[] }));
vi.mock('@/ui/ink/runSessionActionSelector', () => ({
  canUseInkSelector: () => true,
  runSessionActionSelector: async (params: { rows: readonly SessionActionSelectorRow[] }) => {
    selector.rows = [...params.rows];
    return { type: 'cancelled' as const };
  },
}));

import { handleAttachCommand } from './attach';
import { handleResumeCommand, type ResumeCommandDeps } from './resume';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); env.restore(); reloadConfiguration(); selector.rows = []; });

const homeId = 'srv_12345678901234567890123456789016';
const accountId = 'rotated-resume-owner';
const machineId = 'machine-1';
const sharedInGrant = { accessLevel: 'view', canApprovePermissions: false } as const;
const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'paired',
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;

/**
 * A terminal signed in again after two recovery-key replacements, against its Home over HTTP. Every Session row is
 * written by the real writers: `retained` rows with the original Account key, `current` rows with current custody.
 */
async function signedInTerminal(dir: string) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account });
  onTestFinished(async () => { await home.close(); });
  env.patch({ HAPPIER_HOME_DIR: dir, ...Object.fromEntries(CLI_HOME_SELECTION_ENV_KEYS.map(key => [key, undefined])),
    HAPPIER_SERVER_URL: home.origin });
  reloadConfiguration();
  await persistTerminalEnrollmentCredential({ token, runtimeOrigin: home.origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const credentials = (await persistence.readStoredCredentialsForServerId(configuration.activeServerId))!;
  expect(credentials.encryption?.type).toBe('rotatedContent');

  const original = { token, encryption: { type: 'legacy' as const, secret: account.original } };
  const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.currentness.accountScopedWriteV2At });
  const metadata = (id: string, title: string) => ({ path: `/host/${id}`, host: hostname(), machineId, flavor: 'claude',
    claudeSessionId: `native-${id}`, summary: { text: title, updatedAt: 5 } });
  const dataKeys = new Map<string, Uint8Array>();
  /** Stores a Session as `writer` created it; `layout0` is the pre-envelope shape, `sharedIn` a row another Account shares. */
  const store = async (input: Readonly<{ id: string; writer: typeof original | typeof credentials; title: string; layout0?: boolean;
    sharedIn?: boolean; active?: boolean; terminal?: TerminalAttachmentInfo['terminal']; sharedProvider?: boolean }>) => {
    const key = await createResourceDataKey({ credentials: input.writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    dataKeys.set(input.id, key.dataKey);
    const storedMetadata = { ...metadata(input.id, input.title), ...(input.terminal ? { terminal: input.terminal } : {}),
      ...(input.sharedProvider ? { flavor: 'opencode', startedBy: 'daemon', agentRuntimeCapabilitiesV1: {
        localControl: { supported: true, topology: 'shared', attachStrategy: 'provider_attach', remoteWritable: true },
      } } : {}) };
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: input.writer, accountEncryptionMode: 'e2ee',
      storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey', writePolicy,
      metadata: storedMetadata, agentState: null });
    const row = createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(input.id), encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
      agentState: null, active: input.active ?? false,
      ...(input.layout0
        ? { metadata: encodeBase64(encrypt(key.dataKey, 'dataKey', storedMetadata)) }
        : { metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: fields.ownerMetadata }),
    });
    // The Home serves a recipient their grant and never the owner's private envelope.
    const { ownerMetadata: _withheld, ...recipientRow } = row;
    home.state.sessions.set(input.id, input.sharedIn ? { ...recipientRow, share: sharedInGrant, effectiveAccess: { v: 1, level: 'view',
      sources: [], capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [sharedInGrant] }) } } : row);
  };
  const readReleasedLegacyRow = async () => {
    const id = 'released-legacy';
    home.state.sessions.set(id, createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(id), encryptionMode: 'e2ee', dataEncryptionKey: null,
      metadata: encodeBase64(encrypt(account.original, 'legacy', metadata(id, 'Released legacy Session'))),
    }));
    await persistence.writeCredentialsLegacy({ token, secret: account.current, recoveryLocator: account.locator,
      legacyContentKey: account.legacyContentKey });
    const recoveryHolder = await persistence.readStoredCredentialsForServerId(configuration.activeServerId);
    if (!recoveryHolder) throw new Error('Expected the stored recovery-holder credential');
    return { id, recoveryHolder };
  };
  const storeMixedPage = async () => {
    await store({ id: 'current', writer: credentials, title: 'Current' });
    await store({ id: 'retained-v1', writer: original, title: 'Retained layout one' });
    await store({ id: 'retained-v0', writer: original, title: 'Retained layout zero', layout0: true });
  };

  /** Runs one command and returns what it did with the Home's history reads it cost. */
  const counted = async <T>(command: () => Promise<T>) => {
    const before = home.state.historyReads;
    const outcome = await command().then(value => ({ value }), (error: unknown) => ({ error }));
    return { ...outcome, historyReads: home.state.historyReads - before };
  };
  const list = (resumableOnly: boolean, signIn: persistence.StoredCredentials = credentials) => counted(async () => {
    const result = await listSessions({ credentials: signIn, accountSettings: null, includeSystem: false, resumableOnly, includeRows: true });
    return (result.rows ?? []).map(row => [row.id, row.title] as const).sort();
  });
  const commonResumeDeps = {
    readAccountSettingsFn: async () => accountSettingsParse({}),
    resolveContributionRegistryFn: async () => null,
    chdirFn: () => undefined,
  };
  const pick = () => counted(async () => {
    await handleResumeCommand([], { ...commonResumeDeps, readCredentialsFn: async () => credentials });
    return selector.rows.map(row => [row.sessionId, row.title, row.disabled] as const).sort();
  });
  /** `resume <id>` up to the Agent launch: the handler reads the attach file the command wrote for it. */
  const launches: { args: string[]; attach: Awaited<ReturnType<typeof readSessionAttachFromFile>> }[] = [];
  const resume = (sessionId: string, signedIn: persistence.StoredCredentials = credentials, flags: string[] = [], attachDeps?: ResumeCommandDeps['attachDeps']) => counted(async () => {
    const before = launches.length;
    const handler: CommandHandler = async (context) => {
      launches.push({ args: [...context.args],
        attach: await readSessionAttachFromFile(context.directSessionLaunch!.sessionAttachFilePath!) });
    };
    await handleResumeCommand([sessionId, ...flags], { ...commonResumeDeps, readCredentialsFn: async () => signedIn,
      resolveAgentHandlerFn: async () => handler, ...(attachDeps ? { attachDeps } : {}) });
    return launches.slice(before);
  });
  return { home, credentials, original, dataKeys, store, readReleasedLegacyRow, storeMixedPage, list, pick, resume, launches };
}

describe('Sessions written before two recovery-key replacements, listed, picked and resumed through the CLI', () => {
  it('shows retained titles but never continues them, and reads the history once per command', async () => {
    await withTempDir('rotated-resume-', async dir => {
      const t = await signedInTerminal(dir);
      await t.storeMixedPage();
      const titles = [['current', 'Current'], ['retained-v0', 'Retained layout zero'], ['retained-v1', 'Retained layout one']];

      // `session list` shows every title for one lazy read; `--resumable` leaves out what only the history opens.
      expect(await t.list(false)).toEqual({ value: titles, historyReads: 1 });
      expect(await t.list(true)).toEqual({ value: [['current', 'Current']], historyReads: 1 });

      // The `resume` picker names the retained rows but offers only the one whose key is current.
      expect(await t.pick()).toEqual({ value: [['current', 'Current', false], ['retained-v0', 'Retained layout zero', true],
        ['retained-v1', 'Retained layout one', true]], historyReads: 1 });

      // The Agent writes with the key it is handed, so `resume <retained id>` launches nothing and points at forking.
      for (const id of ['retained-v1', 'retained-v0']) {
        expect(await t.resume(id)).toEqual({ error: new Error(RETIRED_SESSION_KEY_REASON), historyReads: 1 });
        expect(await t.resume(id, undefined, ['--background'])).toEqual({ error: new Error(RETIRED_SESSION_KEY_REASON), historyReads: 1 });
      }
      expect(t.launches).toEqual([]);

      // A Session whose key is current still launches, with that key, beside them.
      const resumed = await t.resume('current');
      expect(resumed).toMatchObject({ historyReads: 0, value: [{ attach: { encryptionMode: 'e2ee', encryptionVariant: 'dataKey' } }] });
      const launched = 'value' in resumed ? resumed.value[0]?.attach : undefined;
      expect(launched?.encryptionMode === 'e2ee' ? [...launched.encryptionKey] : null).toEqual([...t.dataKeys.get('current')!]);
    });
  });

  it('refuses to reopen a stopped retired Session through its saved Herdr pane and attaches a running Session', async () => {
    await withTempDir('rotated-resume-attach-', async dir => {
      const t = await signedInTerminal(dir);
      const terminal = (paneId: string): TerminalAttachmentInfo['terminal'] => ({ mode: 'herdr', herdr: {
        sessionName: 'work', socketPath: '/fixture/herdr.sock', paneId, terminalId: `terminal-${paneId}`,
      } });
      const attached: string[] = [];
      const attachDeps: ResumeCommandDeps['attachDeps'] = {
        readActiveMachineIdFn: async () => machineId,
        readTerminalAttachmentInfoFn: async () => null,
        runHerdrAttachFn: async ({ terminal: host }) => { attached.push(host.herdr?.paneId ?? ''); return 0; },
      };
      await t.store({ id: 'current-stopped', writer: t.credentials, title: 'Current stopped', terminal: terminal('current-stopped') });
      await t.store({ id: 'retired-running', writer: t.original, title: 'Retired running', terminal: terminal('retired-running'), active: true });
      await t.store({ id: 'retired-stopped', writer: t.original, title: 'Retired stopped', terminal: terminal('retired-stopped') });
      await t.store({ id: 'retired-stale', writer: t.original, title: 'Retired absent controller',
        terminal: terminal('retired-stale'), active: true, sharedProvider: true });

      expect(await t.resume('current-stopped', undefined, [], attachDeps)).toEqual({ value: [], historyReads: 0 });
      expect(await t.resume('retired-running', undefined, [], attachDeps)).toEqual({ value: [], historyReads: 1 });
      expect.soft(await t.resume('retired-stopped', undefined, [], attachDeps)).toEqual({
        error: new Error(RETIRED_SESSION_KEY_REASON), historyReads: 1,
      });
      const exited = new Error('attach exited');
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw exited; });
      const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {});
      for (const id of ['retired-stopped', 'retired-stale']) {
        exit.mockClear();
        errorOutput.mockClear();
        await expect.soft(handleAttachCommand([id], { ...attachDeps, readCredentialsFn: async () => t.credentials,
          isTmuxAvailableFn: async () => true })).rejects.toBe(exited);
        expect.soft(exit).toHaveBeenCalledWith(1);
        expect.soft(errorOutput).toHaveBeenCalledWith(expect.stringContaining(RETIRED_SESSION_KEY_REASON));
      }
      expect(attached).toEqual(['current-stopped', 'retired-running']);
      expect(t.launches).toEqual([]);
    });
  });

  it('only attaches a live Herdr terminal when the Home still reports a retired Session active', async () => {
    await withTempDir('rotated-herdr-live-', async dir => {
      const t = await signedInTerminal(dir);
      await withHerdrApi(async api => {
        vi.spyOn(herdrRuntimeBinary, 'resolveHerdrRuntimeBinary').mockResolvedValue('fixture-herdr');
        vi.stubEnv('HERDR_PANE_ID', 'current-pane');
        vi.stubEnv('HERDR_SOCKET_PATH', api.socketPath);
        api.panes.add('managed');
        const attach = (id: string) => handleAttachCommand([id], {
          readCredentialsFn: async () => t.credentials,
          readActiveMachineIdFn: async () => machineId,
          readTerminalAttachmentInfoFn: async () => null,
        });
        for (const [id, terminalId] of [['live', 'terminal_1'], ['stale', 'old-terminal']] as const) {
          await t.store({ id, writer: t.original, title: id, active: true, terminal: { mode: 'herdr', herdr: {
            sessionName: 'work', socketPath: api.socketPath, paneId: 'managed', terminalId,
          } } });
        }
        await expect(attach('live')).resolves.toBeUndefined();
        expect(api.requests.filter(({ method }) => method === 'pane.focus')).toHaveLength(1);
        api.requests.length = 0;
        await expect(attach('stale')).rejects.toMatchObject({ code: 'session_key_retired' });
        expect(api.requests.filter(({ method }) => method === 'pane.get' || method === 'pane.focus')).toEqual([]);
      });
    });
  });

  it('shows the released null-DEK Session with recovery custody and never resumes it', async () => {
    await withTempDir('rotated-released-resume-', async dir => {
      const t = await signedInTerminal(dir);
      const { id, recoveryHolder } = await t.readReleasedLegacyRow();
      expect.soft(await t.list(false, recoveryHolder)).toEqual({ value: [[id, 'Released legacy Session']], historyReads: 1 });
      expect(await t.list(true, recoveryHolder)).toEqual({ value: [], historyReads: 1 });
      expect(await t.resume(id, recoveryHolder)).toEqual({ error: new Error(RETIRED_SESSION_KEY_REASON), historyReads: 1 });
      expect(t.launches).toEqual([]);
    });
  });

  it('reads no history for Sessions current custody opens', async () => {
    await withTempDir('rotated-resume-', async dir => {
      const t = await signedInTerminal(dir);
      await t.store({ id: 'current', writer: t.credentials, title: 'Current' });

      expect(await t.list(false)).toEqual({ value: [['current', 'Current']], historyReads: 0 });
      expect(await t.list(true)).toEqual({ value: [['current', 'Current']], historyReads: 0 });
      expect(await t.pick()).toEqual({ value: [['current', 'Current', false]], historyReads: 0 });
      expect(await t.resume('current')).toMatchObject({ historyReads: 0,
        value: [{ args: expect.arrayContaining(['--resume', 'native-current']), attach: { encryptionMode: 'e2ee' } }] });

      // A Session shared into the Account has no owner view of its own, so it never asks for the Account's history.
      await t.store({ id: 'shared-in', writer: t.credentials, title: 'Shared in', sharedIn: true });
      expect(await t.list(false)).toMatchObject({ historyReads: 0, value: [['current', 'Current'], expect.arrayContaining(['shared-in'])] });
    });
  });

  it('reads no history and launches nothing for a sign-in whose keys are withheld', async () => {
    await withTempDir('rotated-resume-', async dir => {
      const t = await signedInTerminal(dir);
      await t.storeMixedPage();
      const withheld: persistence.StoredCredentials = { token, encryption: null,
        encryptionUnavailable: { ok: false, errorCode: 'client_required', error: 'Account keys are withheld from this call' } };

      const resumed = await t.resume('retained-v1', withheld);
      expect(resumed.historyReads).toBe(0);
      expect('error' in resumed).toBe(true);
    });
  });
});
