import { hostname } from 'node:os';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, sealAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { readBuiltInAcpRegistryDefinitionIdV1 } from '@happier-dev/protocol/registries/registrySourcesV1';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildConfiguredAcpBackendSessionMetadata } from '@/agent/acp/catalog/configured/sessionMetadata';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import * as persistence from '@/persistence';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { encodeBase64, encrypt } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { persistTerminalEnrollmentCredential } from '@/auth/persistTerminalEnrollmentCredential';
import { configuration, reloadConfiguration } from '@/configuration';
import { readSessionAttachFromFile } from '@/agent/runtime/sessionAttach';
import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import * as herdrRuntimeBinary from '@/integrations/herdr/runtimeBinary';
import type { CommandHandler } from '@/cli/commandRegistry';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { readSessionOwnerMetadata } from '@/daemon/workflows/heldWorkflowStepSession';
import { activatePendingInactiveSession } from '@/daemon/sessions/activatePendingInactiveSession';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { buildPendingSessionWakeBindingV1, withPendingSessionWakeProofV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { listSessions } from '@/session/services/listSessions';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { CLI_HOME_SELECTION_ENV_KEYS, createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { TerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import type { SessionActionSelectorRow } from '@/ui/ink/SessionActionSelector';

const selector = vi.hoisted(() => ({ rows: [] as SessionActionSelectorRow[], selection: null as string | null }));
vi.mock('@/ui/ink/runSessionActionSelector', () => ({
  canUseInkSelector: () => true,
  runSessionActionSelector: async (params: { rows: readonly SessionActionSelectorRow[] }) => {
    selector.rows = [...params.rows];
    const row = params.rows.find(row => row.sessionId === selector.selection && !row.disabled);
    if (row) return { type: 'selected' as const, sessionId: row.sessionId };
    return { type: 'cancelled' as const };
  },
}));

import { handleAttachCommand } from './attach';
import { handleResumeCommand, type ResumeCommandDeps } from './resume';
import { handleSessionCommand } from './session';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', ...CLI_HOME_SELECTION_ENV_KEYS]);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); env.restore(); reloadConfiguration(); selector.rows = []; selector.selection = null; });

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
async function signedInTerminal(dir: string, configure?: Parameters<typeof startReplacedRecoveryHome>[0]['configure']) {
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const home = await startReplacedRecoveryHome({ homeId, accountId, account, configure });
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
    sharedIn?: boolean; active?: boolean; terminal?: TerminalAttachmentInfo['terminal']; sharedProvider?: boolean;
    metadata?: Record<string, unknown>; tag?: string }>) => {
    const key = await createResourceDataKey({ credentials: input.writer, mode: 'e2ee', suite: 'self', purpose: 'session' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session producer');
    dataKeys.set(input.id, key.dataKey);
    const storedMetadata = { ...(input.metadata ?? metadata(input.id, input.title)), ...(input.terminal ? { terminal: input.terminal } : {}),
      ...(input.sharedProvider ? { flavor: 'opencode', startedBy: 'daemon', agentRuntimeCapabilitiesV1: {
        localControl: { supported: true, topology: 'shared', attachStrategy: 'provider_attach', remoteWritable: true },
      } } : {}) };
    const storedFields = input.layout0
      ? { metadata: encodeBase64(encrypt(key.dataKey, 'dataKey', storedMetadata)) }
      : (() => {
        const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: input.writer, accountEncryptionMode: 'e2ee',
          storedContentMode: 'e2ee', encryptionKey: key.dataKey, encryptionVariant: 'dataKey', writePolicy,
          metadata: storedMetadata, agentState: null });
        return { metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: fields.ownerMetadata };
      })();
    const row = createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(input.id), encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
      agentState: null, active: input.active ?? false, ...(input.tag ? { tag: input.tag } : {}),
      ...storedFields,
    });
    // The Home serves a recipient their grant and never the owner's private envelope.
    const { ownerMetadata: _withheld, ...recipientRow } = row;
    home.state.sessions.set(input.id, input.sharedIn ? { ...recipientRow, share: sharedInGrant, effectiveAccess: { v: 1, level: 'view',
      sources: [], capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [sharedInGrant] }) } } : row);
  };
  const storeFormerlyPlain = (id: string) => {
    const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: original, accountEncryptionMode: 'e2ee',
      storedContentMode: 'plain', writePolicy, metadata: metadata(id, 'Originally plaintext'), agentState: null });
    const row = createCurrentSessionProjectionRecordFixture({
      ...createSessionNotificationContextFixture(id), encryptionMode: 'plain', active: false, dataEncryptionKey: null,
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, agentState: null,
    });
    home.state.sessions.set(id, row);
    return row;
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
  return { home, credentials, original, dataKeys, store, storeFormerlyPlain, metadata, readReleasedLegacyRow, storeMixedPage, list, pick, resume, launches };
}

describe('Sessions written before two recovery-key replacements, listed, picked and resumed through the CLI', () => {
  it('reads the private facts of a plaintext Session after Account recovery-key replacement', async () => {
    await withTempDir('rotated-plain-resume-', async dir => {
      const t = await signedInTerminal(dir);
      const sessionId = 'originally-plain';
      const rawSession = t.storeFormerlyPlain(sessionId);
      const params = { credentials: t.credentials, rawSession, sessionId, accountEncryptionMode: 'e2ee' as const };
      const privateFacts = { path: '/host/originally-plain', machineId, claudeSessionId: 'native-originally-plain' };

      t.home.state.historyStatus = 404;
      await expect.soft(readSessionOwnerMetadata(params)).rejects.toMatchObject({ code: 'account_kv_unavailable', status: 404 });
      await expect.soft(resolveExistingSessionAttachContext({ ...params, token })).resolves.toMatchObject({
        ok: false, reason: 'fetchFailed',
      });

      t.home.state.historyStatus = 200;
      await expect.soft(readSessionOwnerMetadata(params)).resolves.toMatchObject(privateFacts);
      await expect.soft(resolveExistingSessionAttachContext({ ...params, token })).resolves.toMatchObject({
        ok: true, metadata: privateFacts,
      });
      expect.soft(await t.list(true)).toEqual({ value: [[sessionId, 'Originally plaintext']], historyReads: 1 });
      expect(await t.resume(sessionId)).toMatchObject({
        value: [{ args: expect.arrayContaining(['--existing-session', sessionId, '--resume', 'native-originally-plain']),
          attach: { encryptionMode: 'plain' } }],
      });
    });
  });

  it('starts a stopped plaintext Session after its Account owner sends a signed message', async () => {
    await withTempDir('rotated-plain-wake-', async dir => {
      const t = await signedInTerminal(dir);
      const sessionId = 'waiting-plain';
      const localId = 'message-1';
      const rawSession = t.storeFormerlyPlain(sessionId);
      const admittedTarget = { homeId, accountId, sessionId, machineId,
        installationId: (await readOrCreateInstallationIdentity()).installationId };
      const record = { role: 'user', content: { type: 'text', text: 'Continue.' }, meta: {} };
      const signed = withPendingSessionWakeProofV1(record, buildPendingSessionWakeBindingV1({
        target: admittedTarget, localId, sessionKey: null,
        launch: projectSessionWakeLaunchFromMetadata(t.metadata(sessionId, 'Originally plaintext')),
      }), resolveAccountProofKeys(t.credentials));
      t.home.state.pending.set(sessionId, [{ localId, messageRole: 'user', status: 'queued',
        content: { t: 'plain', v: signed } }]);
      t.home.state.sessions.set(sessionId, { ...rawSession, pendingCount: 1, pendingVersion: 1,
        pendingActivationAuthorization: { requestId: localId, requestedAt: 1, status: 'waiting', admittedTarget } });
      const spawnSessionForInternalResume = vi.fn(async () => {
        const stored = t.home.state.sessions.get(sessionId)!;
        expect(stored).toMatchObject({ encryptionMode: 'plain', dataEncryptionKey: null });
        expect(tryDecryptSessionOwnerMetadataView({ credentials: t.credentials, rawSession: stored, accountEncryptionMode: 'e2ee' }))
          .toMatchObject({ path: '/host/waiting-plain', machineId, claudeSessionId: 'native-waiting-plain' });
        return { type: 'success' as const, sessionId };
      });
      await expect(activatePendingInactiveSession({ credentials: t.credentials, machineId, sessionId,
        requestId: localId, pendingVersion: 1, spawnSessionForInternalResume,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }) }))
        .resolves.toEqual({ status: 'activated' });
    });
  });

  it('keeps recovery-history failures retryable in the original message and Session Open Actions', async () => {
    await withTempDir('rotated-plain-actions-', async dir => {
      const t = await signedInTerminal(dir);
      const sessionId = 'cmaaaaaaaaaaaaaaaaaaaaaaa';
      t.storeFormerlyPlain(sessionId);
      const invokeMachine = vi.fn(async () => ({ type: 'success', sessionId }));
      const deps = createCliActionDeps({
        token, credentials: t.credentials, sessionId, mode: 'plain', ctx: null,
        serverId: configuration.activeServerId, serverIdentityId: homeId, serverHttpBaseUrl: t.home.origin,
        machineActionDirectTargetTransport: { machineId, invoke: invokeMachine },
      });
      const open = () => deps.sessionOpen({ sessionId, serverId: configuration.activeServerId }, {
        surface: 'cli', authority: 'present_user',
      });
      const send = () => deps.sessionSendMessage({
        sessionId, message: 'Continue the Session', callerSurface: 'mcp', actionCaller: { kind: 'host' },
        context: { surface: 'mcp', authority: 'account_automation' },
        requestedAction: { v: 1, kind: 'enqueue' }, messageMeta: {},
        authoredInput: { sessionId, message: 'Continue the Session' },
      });
      t.home.state.historyStatus = 404;
      await expect.soft(send()).rejects.toMatchObject({ code: 'account_kv_unavailable', status: 404 });
      await expect.soft(open()).rejects.toMatchObject({ code: 'account_kv_unavailable', status: 404 });
      expect(invokeMachine).not.toHaveBeenCalled();

      t.home.state.historyStatus = 200;
      await expect.soft(open()).resolves.toMatchObject({ ok: true, status: 'opened', sessionId });
      expect(invokeMachine).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        type: 'resume-session', sessionId, directory: `/host/${sessionId}`,
      }), expect.anything());
    });
  });

  it('uses one exact read per selector and opens a prefix match once', async () => {
    await withTempDir('resume-selectors-', async dir => {
      const t = await signedInTerminal(dir);
      const shortId = 'short';
      const tag = 'saved-project-session';
      const prefix = 'project-session-id';
      const fullId = `${prefix}-1`;
      const missing = 'missing-session-id';
      await t.store({ id: shortId, writer: t.credentials, title: 'Short ID' });
      await t.store({ id: fullId, writer: t.credentials, title: 'Tagged Session', tag });

      const cases = [
        { input: shortId, id: shortId, exactReads: [shortId], listReads: 0 },
        { input: fullId, id: fullId, exactReads: [fullId], listReads: 0 },
        { input: tag, id: fullId, exactReads: [tag, fullId], listReads: 0 },
        { input: prefix, id: fullId, exactReads: [prefix, fullId], listReads: 2 },
      ];
      for (const { input, id, exactReads, listReads } of cases) {
        const beforeExact = t.home.state.exactSessionReads.length;
        const beforeList = t.home.state.sessionListReads;
        expect(await t.resume(input)).toMatchObject({
          value: [{ args: expect.arrayContaining(['--existing-session', id]) }],
        });
        expect.soft(t.home.state.exactSessionReads.slice(beforeExact), input).toEqual(exactReads);
        expect(t.home.state.sessionListReads - beforeList, input).toBe(listReads);
      }

      const beforeMissing = t.home.state.exactSessionReads.length;
      expect(await t.resume(missing)).toHaveProperty('error');
      expect.soft(t.home.state.exactSessionReads.slice(beforeMissing)).toEqual([missing]);

      selector.selection = shortId;
      const beforePicker = t.home.state.exactSessionReads.length;
      expect(await t.resume('')).toMatchObject({
        value: [{ args: expect.arrayContaining(['--existing-session', shortId]) }],
      });
      expect(t.home.state.exactSessionReads.slice(beforePicker)).toEqual([shortId]);
    });
  });

  it('continues earlier conversations by ID and from the picker', async () => {
    await withTempDir('rotated-resume-', async dir => {
      const t = await signedInTerminal(dir);
      await t.storeMixedPage();
      const titles = [['current', 'Current'], ['retained-v0', 'Retained layout zero'], ['retained-v1', 'Retained layout one']];

      // Listing and inspecting the picker does not write.
      expect(await t.list(false)).toEqual({ value: titles, historyReads: 1 });
      expect.soft(await t.list(true)).toEqual({ value: titles, historyReads: 1 });

      expect.soft(await t.pick()).toEqual({ value: [['current', 'Current', false], ['retained-v0', 'Retained layout zero', false],
        ['retained-v1', 'Retained layout one', false]], historyReads: 1 });
      expect(t.home.state.sessionKeyRefreshes).toHaveLength(0);

      for (const id of ['retained-v1', 'retained-v0']) {
        const interactive = id === 'retained-v0';
        selector.selection = interactive ? id : null;
        const resumed = await t.resume(interactive ? '' : id);
        expect.soft(resumed).toMatchObject({ historyReads: 1, value: [
          { args: expect.arrayContaining(['--existing-session', id, '--resume', `native-${id}`]),
            attach: { encryptionMode: 'e2ee', encryptionKey: t.dataKeys.get(id) } },
        ] });
      }
      expect.soft(t.home.state.sessionKeyRefreshes.map(row => [row.sessionId, row.entries.map(entry => entry.recipientAccountId)]))
        .toEqual([['retained-v1', [accountId]], ['retained-v0', [accountId]]]);

      // A Session whose key is current still launches, with that key, beside them.
      const resumed = await t.resume('current');
      expect(resumed).toMatchObject({ historyReads: 0, value: [{ attach: { encryptionMode: 'e2ee', encryptionVariant: 'dataKey' } }] });
      const launched = 'value' in resumed ? resumed.value[0]?.attach : undefined;
      expect(launched?.encryptionMode === 'e2ee' ? [...launched.encryptionKey] : null).toEqual([...t.dataKeys.get('current')!]);
    });
  });

  it('reopens a stopped Session through its saved Herdr pane and attaches a running Session', async () => {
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
      expect.soft(await t.resume('retired-stopped', undefined, [], attachDeps)).toEqual({ value: [], historyReads: 1 });
      await expect.soft(handleAttachCommand(['retired-stale'], { ...attachDeps, readCredentialsFn: async () => t.credentials,
        isTmuxAvailableFn: async () => true })).resolves.toBeUndefined();
      expect(attached).toEqual(['current-stopped', 'retired-running', 'retired-stopped', 'retired-stale']);
      expect(t.launches).toEqual([]);
    });
  });

  it('opens a preserved Herdr pane after applying the current Session key copy', async () => {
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
        await expect.soft(attach('stale')).resolves.toBeUndefined();
        expect.soft(api.requests.filter(({ method }) => method === 'pane.get' || method === 'pane.focus').map(({ method }) => method))
          .toEqual(['pane.get', 'pane.focus']);
        expect(t.home.state.sessionKeyRefreshes.map(row => row.sessionId)).toContain('stale');
      });
    });
  });

  it('shows the released null-DEK Session with recovery custody and never resumes it', async () => {
    await withTempDir('rotated-released-resume-', async dir => {
      const t = await signedInTerminal(dir);
      const { id, recoveryHolder } = await t.readReleasedLegacyRow();
      expect.soft(await t.list(false, recoveryHolder)).toEqual({ value: [[id, 'Released legacy Session']], historyReads: 1 });
      expect(await t.list(true, recoveryHolder)).toEqual({ value: [], historyReads: 1 });
      expect(await t.resume(id, recoveryHolder)).toMatchObject({
        error: { message: expect.stringContaining('Start a new Session') },
        historyReads: 1,
      });
      expect(t.launches).toEqual([]);
    });
  });

  it('refuses to open a Session when the Home supplies no history', async () => {
    await withTempDir('resume-no-history-', async dir => {
      const t = await signedInTerminal(dir);
      await t.store({ id: 'older', writer: t.original, title: 'Older' });
      t.home.state.historyStatus = 404;

      expect(await t.resume('older')).toMatchObject({
        error: { code: 'account_kv_unavailable', status: 404 },
        historyReads: 1,
      });
      expect(t.launches).toEqual([]);
      expect(t.home.state.sessionKeyRefreshes).toEqual([]);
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

it('agrees on configured ACP resume in the CLI picker, list, and direct launch', async () => {
  await withTempDir('configured-acp-resume-', async dir => {
    const cases = [
      { id: 'can-load', supportsLoadSession: true, vendorResumeId: 'native-conversation' },
      { id: 'load-disabled', supportsLoadSession: false, vendorResumeId: 'cannot-reopen' },
      { id: 'no-native-id', supportsLoadSession: true, vendorResumeId: null },
    ];
    const gooseDefinitionId = readBuiltInAcpRegistryDefinitionIdV1('goose');
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
      ...cases, { id: gooseDefinitionId, supportsLoadSession: true },
    ].map(({ id, supportsLoadSession }) => ({
      id, title: id, name: id, createdAt: 1, updatedAt: 1, env: {},
      launch: { kind: 'command', command: process.execPath, args: [] },
      capabilities: { supportsLoadSession },
    })) });
    let content: ReturnType<typeof sealAcpCatalogContentV1>;
    let catalogReads = 0;
    const { home, credentials, store } = await signedInTerminal(dir, app => {
      app.get(ACP_CATALOG_ROWS_ROUTE_V1, async request => {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        catalogReads += 1;
        return { status: 'present', revision: 1, content };
      });
    });
    const { mode, material, admittedWritePolicy } = await resolveCliAccountContentStorageContext({
      credentials, serverBaseUrl: home.origin,
    });
    content = sealAcpCatalogContentV1({ mode, material, writePolicy: admittedWritePolicy, record: catalog });
    const storeConfigured = async ({ id, vendorResumeId }: typeof cases[number], terminal?: TerminalAttachmentInfo['terminal']) => {
      const { flavor, runtimeDescriptorV1 } = buildConfiguredAcpAgentSelectionV1(id);
      const metadata = { path: dir, host: hostname(), machineId, flavor, runtimeDescriptorV1,
        summary: { text: id, updatedAt: 5 },
        ...buildConfiguredAcpBackendSessionMetadata({ backendId: id, title: id }),
        ...(vendorResumeId ? { nativeResumeIdentityV1: { v: 1, vendorResumeId } } : {}) };
      await store({ id, writer: credentials, title: id, metadata, ...(terminal ? { active: true, terminal } : {}) });
    };
    for (const entry of cases) {
      await storeConfigured(entry);
    }
    await store({ id: 'released-goose', writer: credentials, title: 'Released Goose', layout0: true,
      metadata: { path: dir, host: hostname(), machineId, flavor: 'goose',
        acpTransportV1: { v: 1, provider: 'goose' }, gooseSessionId: 'native-goose-conversation' } });

    const launches: string[][] = [];
    const handler: CommandHandler = async ({ args }) => { launches.push([...args]); };
    const resume = (args: string[], terminalRuntime?: ResumeCommandDeps['terminalRuntime']) => handleResumeCommand(args, {
      readCredentialsFn: async () => credentials,
      readAccountSettingsFn: async () => accountSettingsParse({}),
      resolveConfiguredAcpCatalogHandlerFn: async () => handler,
      terminalRuntime,
      chdirFn() {},
    });
    const output = captureConsoleJsonOutput<{ ok: boolean; data: { sessions: { id: string }[] } }>();
    try {
      await handleSessionCommand(['list', '--resumable', '--json'], { readCredentialsFn: async () => credentials });
      const listed = output.json();
      expect.soft(listed.ok).toBe(true);
      expect.soft(listed.data.sessions.map(({ id }) => id).sort()).toEqual(['can-load', 'released-goose']);
    } finally {
      output.restore();
    }
    expect.soft(catalogReads).toBe(1);

    await resume([]);
    expect.soft(catalogReads).toBe(2);
    expect.soft(Object.fromEntries(selector.rows.map(row => [row.sessionId, row.disabled]))).toEqual({
      'can-load': false, 'load-disabled': true, 'no-native-id': true, 'released-goose': false,
    });

    await expect.soft(resume(['can-load'])).resolves.toBeUndefined();
    await expect.soft(resume(['released-goose'])).resolves.toBeUndefined();
    await expect.soft(resume(['load-disabled'])).rejects.toThrow('agent_unsupported');
    await expect.soft(resume(['no-native-id'])).rejects.toThrow('vendor_resume_id_missing');
    const expectedResumeArgs = [
      '--backend', 'can-load', '--existing-session', 'can-load', '--resume', 'native-conversation',
    ];
    const expectedGooseArgs = ['--backend', gooseDefinitionId, '--existing-session', 'released-goose', '--resume', 'native-goose-conversation'];
    expect(launches).toEqual([expect.arrayContaining(expectedResumeArgs), expect.arrayContaining(expectedGooseArgs)]);

    // The pane is restored, but the relay still shows the previous runner as active.
    const herdr = { sessionName: 'work', socketPath: '/fixture/herdr.sock', terminalId: 'term_restored', paneId: 'restored' };
    await storeConfigured(cases[0]!, { mode: 'herdr', herdr });
    await expect(resume(['can-load'], {
      mode: 'herdr', herdrSessionName: herdr.sessionName, herdrSocketPath: herdr.socketPath, herdrPaneId: herdr.paneId,
    })).resolves.toBeUndefined();
    expect(launches).toEqual([expect.arrayContaining(expectedResumeArgs), expect.arrayContaining(expectedGooseArgs),
      expect.arrayContaining(expectedResumeArgs)]);

    // Deleting the Account definition preserves history, and the next open refuses to launch it.
    content = sealAcpCatalogContentV1({ mode, material, writePolicy: admittedWritePolicy,
      record: { v: 1, definitions: catalog.definitions.filter(({ id }) => id !== gooseDefinitionId) } });
    await expect(resume(['released-goose'])).rejects.toThrow('agent_unsupported');
    expect(launches).toHaveLength(3);
  });
});
