import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import * as undici from 'undici';
import { get } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS, OFFICE_EDITOR_WORKSPACE_SERVICE } from '@happier-dev/plugins-office-editor';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountProfileV4Schema, QualifiedConnectedAccountRefListV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpError, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { revisionFromWorkspaceStat } from '@happier-dev/plugin-sdk/protocol';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { officeEditorLaunch } from '../../../../../packages/plugins/office-editor/src/openContract';
import { signWopiRequest } from '../../../../../packages/plugins/office-editor/test/signWopiRequest';
import { admitWorkspaceOfficeDocument } from '../../../../../packages/plugins/office-editor/src/workspaceDocument';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

afterEach(() => vi.restoreAllMocks());

const actions = [OFFICE_EDITOR_OPEN, ...Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS)];

it('refuses signed Restricted guest Office Actions before discovery, a port or a draft', async () => {
  const checkout = vi.fn(async () => { throw new Error('Restricted Office must have no checkout'); });
  const publishDocumentListener = vi.fn(async () => { throw new Error('Restricted Office must have no route'); });
  await onAnotherPersonsMachine({
    mode: 'plain', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: checkout, publishDocumentListener },
  }, async machine => {
    const source = { kind: 'workspaceFile', machineId, workspaceId: 'office', path: 'report.docx' };
    const beforeFiles = (await readdir(machine.pluginHome!, { recursive: true })).sort();
    for (const action of actions) {
      const sealed = await machine.sealAction('action.invoke', { action, input: { source } }, 'use', { restrictedTarget: true });
      const before = machine.requests.length;
      const failureCause = { phase: 'execution_authorization', errorClass: 'RpcError',
        errorCode: 'access_denied', nativeErrorReason: RESTRICTED_MACHINE_REASON, httpStatus: null } as const;
      expect(await machine.deliver(sealed)).toMatchObject({ ok: false, errorCode: 'access_denied', failureCause });
      const parsed = ExternalActionHttpErrorSchema.parse({
        error: 'invalid_request', code: 'access_denied', requestId: sealed.envelope.requestId, failureCause,
      });
      if (parsed.error !== 'invalid_request') throw new Error('Expected the invalid request projection');
      const relay = projectExternalActionHttpError(parsed.code, sealed.envelope.requestId, undefined, undefined, undefined, undefined, failureCause, 'daemon');
      expect(relay.statusCode).toBe(400);
      expect(projectExternalActionHttpFailureV1(relay.payload)).toEqual({
        ok: false, errorCode: 'access_denied', error: 'access_denied', effectAttempted: false,
        requestId: sealed.envelope.requestId, failureCause,
      });
      // The computer accepts a contributed Action only through action.invoke, never by its own id.
      const direct = await machine.sealAction(formatQualifiedPluginActionId(action), { source }, 'manage', { restrictedTarget: true });
      expect(await machine.deliver(direct)).toMatchObject({ ok: false, errorCode: 'invalid_action' });
      expect(machine.requests.slice(before)).toEqual([]);
      expect(checkout).not.toHaveBeenCalled();
      expect(publishDocumentListener).not.toHaveBeenCalled();
      expect((await readdir(machine.pluginHome!, { recursive: true })).sort()).toEqual(beforeFiles);
    }
  });
});

it('takes the normal Office Action path for the owner of their Restricted computer', async () => {
  await onAnotherPersonsMachine({
    mode: 'plain', signerId: custodianId, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: async () => undefined },
  }, async machine => {
    for (const action of actions) {
      const unsignedOperand = { action, input: {} };
      const full = await machine.deliver(await machine.sealAction('action.invoke', unsignedOperand, 'manage'));
      const restricted = await machine.deliver(await machine.sealAction('action.invoke', unsignedOperand, 'manage', { restrictedTarget: true }));
      expect(full).toMatchObject({ ok: false });
      expect(restricted).toEqual(full);
      expect(restricted).not.toMatchObject({ failureCause: { nativeErrorReason: RESTRICTED_MACHINE_REASON } });
    }
  });
});


it('reads and discards a real refused draft through a signed encrypted Full Use guest request', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'guest-office-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const workspaceId = 'office-guest-workspace';
  const source = { kind: 'workspaceFile', machineId, workspaceId, path: 'report.docx' } as const;
  const path = join(folder, source.path);
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const first = Buffer.from('opened edition');
  const saved = Buffer.from('accepted edit');
  const competitor = Buffer.from('new edition from another editor');
  const draft = Buffer.from('refused edit');
  await writeFile(path, first);
  const openFilesystem = (rootPath: string, signal?: AbortSignal) =>
    openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  const checkout = await openFilesystem(folder);
  if (!checkout) throw new Error('Temporary checkout unavailable');

  await onAnotherPersonsMachine({
    mode: 'e2ee', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: ({ rootPath, signal }) => openFilesystem(rootPath, signal) },
  }, async machine => {
    // Produce the draft with the Office document writer against a real checkout and a competing write.
    const pluginData = resolvePluginStorePaths({ happyHomeDir: machine.pluginHome }).storageDir;
    const unavailable = createUnavailablePluginServices();
    const services = createUnavailablePluginServices({ bindings: {
      fs: { ...unavailable.fs, getPluginDataDirectory: async () => join(pluginData, OFFICE_EDITOR_OPEN.pluginId, 'fs', 'office') },
      worktreeEnvironment: {
        admitCheckout: async () => checkout,
        readDotenv: async () => { throw new Error('Unexpected worktree dotenv read'); },
        listDotenv: async () => { throw new Error('Unexpected worktree dotenv listing'); },
      },
      logger: { ...unavailable.logger, warn() {} },
    } });
    const context: PluginInvocationContext = {
      plugin: { id: OFFICE_EDITOR_OPEN.pluginId, version: '0.0.0-test' },
      contribution: { id: OFFICE_EDITOR_OPEN.localId, qualifiedId: formatQualifiedPluginActionId(OFFICE_EDITOR_OPEN) },
      surface: 'ui', invokedAtMs: Date.now(),
      requesterAccount: { accountId: requesterId }, services, signal: new AbortController().signal,
    };
    const document = await admitWorkspaceOfficeDocument(context, source, digest(first));
    const accepted = await document.write(saved, document.opened.head);
    if (!accepted.ok) throw new Error('Expected the first save to succeed');
    expect(await readFile(path)).toEqual(saved);
    await writeFile(path, competitor);
    const refused = await document.write(draft, accepted.head);
    if (refused.ok || !refused.recovery) throw new Error('Expected the competing write to leave an Office draft');
    const { id } = refused.recovery;

    const invoke = async (action: typeof OFFICE_EDITOR_RECOVERY_ACTIONS[keyof typeof OFFICE_EDITOR_RECOVERY_ACTIONS], operand: Record<string, unknown>) => {
      const observedSha256 = digest(competitor);
      const request = { action, input: { source, observedSha256,
        observedRevision: revisionFromWorkspaceStat(competitor.byteLength, observedSha256), ...operand } };
      const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
      if (scope?.kind !== 'checkouts') throw new Error('Office did not carry its encrypted requester checkout');
      const projectRows = selectProjectRequestRowsV1({
        workspaceRefs: [{ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 }],
        organizations: [],
      }, machineId, scope.workspaceIds);
      return await machine.deliver(await machine.sealAction('action.invoke', request, 'use', {
        projectRows, ...(action === OFFICE_EDITOR_RECOVERY_ACTIONS.discard ? { confirmed: true } : {}),
      }));
    };
    expect(await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.inspect, { recovery: { id } })).toMatchObject({
      ok: true, result: { kind: 'connected_recovery', recovery: { id, bytesBase64: draft.toString('base64') } },
    });
    const discarded = await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.discard, { discardRecovery: { id } });
    expect(discarded, JSON.stringify(discarded)).toMatchObject({
      ok: true, result: { kind: 'connected_recovery_discarded' },
    });
    expect(await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.inspect, { recovery: { id } })).toMatchObject({
      ok: true, result: { kind: 'no_connected_recovery' },
    });
    expect(await readFile(path)).toEqual(competitor);
  });
});

const gitlabSetup = { pluginId: GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: 'gitlab/setup-repository-event' } as const;

vi.mock('undici', async importOriginal => ({ ...await importOriginal<typeof import('undici')>(), fetch: vi.fn() }));

const collabora = OFFICE_EDITOR_WORKSPACE_SERVICE;
const guestDestination = 'https://guest-collabora.test/';
const ownerDestination = 'https://owner-collabora.test/';
const otherDestination = 'https://other-collabora.test/';

it.each([
  { mode: 'plain', profile: 'connected', destination: guestDestination, failure: 'shared_resource' },
  { mode: 'plain', profile: 'connected', destination: guestDestination, failure: null },
  { mode: 'e2ee', profile: 'connected', destination: guestDestination, failure: null },
  { mode: 'e2ee', profile: 'connected', destination: ownerDestination, failure: 'not_selected' },
  { mode: 'e2ee', profile: 'disconnected', destination: guestDestination, failure: 'office_editor_account_not_connected' },
  { mode: 'e2ee', profile: 'expired', destination: guestDestination, failure: 'office_editor_account_reconnect_required' },
  { mode: 'e2ee', profile: 'needs_reauth', destination: guestDestination, failure: 'office_editor_account_reconnect_required' },
  { mode: 'e2ee', profile: 'connected', destination: guestDestination, failure: 'withdrawn' },
] as const)('signed $mode Open for $profile at $destination (expected refusal: $failure)', async ({ mode, profile, destination, failure }) => {
  const folder = await mkdtemp(join(tmpdir(), 'guest-office-open-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const workspaceId = 'office-guest-open';
  const source = { kind: 'workspaceFile', machineId, workspaceId, path: 'report.docx' } as const;
  const workspace = { id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 };
  const bytes = await readFile(new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/word-section-marks.docx', import.meta.url));
  await writeFile(join(folder, source.path), bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const edition = { revision: revisionFromWorkspaceStat(bytes.byteLength, sha256), sha256 };
  const selectedRef = { service: collabora, accountId: destination };
  const accountRequests: unknown[] = [];
  const privateLabel = 'fixture profile label must not appear in Open output';
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { n, e } = keys.publicKey.export({ format: 'jwk' });
  const modulus = Buffer.from(n!, 'base64url').toString('base64');
  const exponent = Buffer.from(e!, 'base64url').toString('base64');
  const discover = vi.fn(async () => new Response('<wopi-discovery><net-zone><app>' +
    '<action name="edit" ext="docx" urlsrc="https://guest-collabora.test/browser/cool.html?"/>' +
    '</app></net-zone>' + `<proof-key modulus="${modulus}" exponent="${exponent}" oldmodulus="${modulus}" oldexponent="${exponent}"/></wopi-discovery>`));
  const route = new AbortController();
  const publishDocumentListener = vi.fn<NonNullable<NonNullable<Parameters<typeof onAnotherPersonsMachine>[0]['bundledPlugins']>['publishDocumentListener']>>(
    async () => ({ url: 'https://document-fixture.test/', expiresAt: Date.now() + 60_000, signal: route.signal, close: async () => route.abort() }),
  );
  onTestFinished(() => route.abort());
  let signInCurrent = true;
  await onAnotherPersonsMachine({
    mode, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: {
      pluginIds: [OFFICE_EDITOR_OPEN.pluginId], publishDocumentListener,
      openWorktreeCheckout: ({ rootPath, signal }) =>
        openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }),
    },
    homeRoutes(app) {
      if (failure === 'withdrawn') {
        app.addHook('onResponse', async request => {
          // Home withdraws the guest sign-in after the signed ingress admits the request.
          if (request.url.split('?')[0] === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) signInCurrent = false;
        });
      }
      const row = (accountId: string, health: typeof profile) => QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: collabora, accountId }, authenticationModeId: health === 'disconnected' ? null : 'server', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'office-config-1',
        status: health === 'disconnected' || health === 'expired' ? 'connected' : health, ...(health === 'expired' ? { expiresAt: 1 } : {}),
        configurationReady: true, scopes: [], displayName: privateLabel,
      });
      const guest = [row(guestDestination, profile), row(otherDestination, 'connected')];
      const owner = [row(ownerDestination, 'connected')];
      app.get<{ Querystring: { accounts?: string } }>('/v4/connect/qualified/accounts', async ({ headers, query }, reply) => {
        const actor = readAccountIdFromToken(headers.authorization?.replace(/^Bearer /u, '') ?? '');
        const profiles = actor === requesterId ? guest : actor === custodianId ? owner : [];
        const refs = query.accounts ? parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefListV4Schema, query.accounts) : null;
        accountRequests.push({ actor, refs });
        if (actor === requesterId && !signInCurrent) return reply.code(403).send({ error: 'forbidden' });
        return refs ? { accounts: profiles.filter(({ ref }) => refs.some(candidate => candidate.accountId === ref.accountId)) }
          : { service: collabora, accounts: profiles };
      });
      app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/:operation`, async request =>
        projectAccountRowsReadHttpResponse([createPlainProjectAccountRefRow(workspace)], request.url, request.body).data);
    },
  }, async machine => {
    const homeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).startsWith(guestDestination) ? discover() : homeFetch(input, init));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const request = { action: OFFICE_EDITOR_OPEN, input: { source, edition, title: source.path, destination,
      parentOrigin: 'https://happier.test', selection: failure === 'shared_resource'
        ? { teamId: 'fixture-team', selection: { source: 'team_resource', resourceId: 'collabora-pool', deliveryMode: 'brokered' } }
        : selectedRef } };
    const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
    if (scope?.kind !== 'checkouts') throw new Error('Office did not carry its encrypted requester checkout');
    const projectRows = selectProjectRequestRowsV1({ workspaceRefs: [workspace], organizations: [] }, machineId, scope.workspaceIds);
    const result = await machine.deliver(await machine.sealAction('action.invoke', request, 'use', {
      confirmed: true, ...(mode === 'e2ee' ? { projectRows } : {}),
    }));
    try {
      if (failure === 'shared_resource') {
        expect(result).toMatchObject({ ok: false, errorCode: 'plugin_action_form_connected_account_options_unavailable',
          details: { actionHandlerInvocation: 'notStarted' } });
        expect(accountRequests).toEqual([]);
        expect(publishDocumentListener).not.toHaveBeenCalled();
        return;
      }
      if (failure === 'withdrawn') {
        expect(result).toMatchObject({ ok: false, errorCode: 'plugin_action_pre_dispatch_unavailable',
          details: { actionHandlerInvocation: 'notStarted' } });
      } else if (failure === 'not_selected') {
        expect(result).toMatchObject({ ok: false, errorCode: 'plugin_action_form_connected_account_options_unavailable',
          details: { actionHandlerInvocation: 'notStarted' } });
      } else if (failure) {
        expect(result).toMatchObject({ ok: true, result: { kind: 'refused', code: failure, edition } });
      } else {
        expect(result).toMatchObject({ ok: true, result: { editorUrl: expect.any(String) } });
        const launch = officeEditorLaunch.parse((result as { result: unknown }).result);
        const wopi = new URL(new URL(launch.editorUrl).searchParams.get('WOPISrc')!);
        wopi.pathname += '/contents';
        wopi.searchParams.set('access_token', launch.form.access_token);
        const port = publishDocumentListener.mock.calls[0]?.[0].port;
        expect(port).toBeDefined();
        await new Promise<void>((resolve, reject) => {
          get(`http://127.0.0.1:${port}${wopi.pathname}${wopi.search}`, {
            headers: signWopiRequest(keys.privateKey, launch.form.access_token, wopi.href),
          }, response => {
            const chunks: Buffer[] = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => {
              try {
                expect(response.statusCode).toBe(200);
                expect(Buffer.concat(chunks)).toEqual(bytes);
                resolve();
              } catch (error) { reject(error); }
            });
          }).on('error', reject);
        });
      }
      expect(accountRequests).toEqual([{ actor: requesterId, refs: [selectedRef] }]);
      expect(JSON.stringify(result)).not.toContain(privateLabel);
      expect(machine.requests.filter(request => request.startsWith('GET /v4/connect/qualified/'))).toEqual([
        'GET /v4/connect/qualified/accounts',
      ]);
      if (failure) expect(publishDocumentListener).not.toHaveBeenCalled();
    } finally { route.abort(); }
  });
});

it('refuses opening the encrypted credential of another signed Action after qualifying its exact account', async () => {
  const action = { pluginId: 'acme.guest-credential', localId: 'verify' };
  const purpose = 'fixture-credential';
  const ref = { service: { pluginId: action.pluginId, localId: 'key' }, accountId: 'guest-key' };
  const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
  const authentication = {
    defaultModeId: 'manual',
    modes: [{ id: 'manual', kind: 'manual' as const, outcomeReconciliation: 'none' as const,
      fields: [{ id: 'token', title: 'Key', schema: { type: 'string' as const }, secret: true }] }],
  };
  const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref, status: 'connected', authenticationModeId: 'manual',
    revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null, configurationReady: true, scopes: [] });
  const reads: unknown[] = [];
  await onAnotherPersonsMachine({
    mode: 'e2ee', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    plugins: [{
      manifest: createPluginManifestV2Fixture({ id: action.pluginId,
        hostAccess: { required: [{ id: purpose, capability: 'connectedAccounts', reason: 'Use the selected key',
          scope: { serviceRefs: [ref.service.localId], operations: ['select', 'use'] } }], optional: [] },
        contributes: {
          connectedAccountDescriptors: [{ id: ref.service.localId, title: 'Fixture credential', authentication }],
          actions: [{ id: action.localId, title: 'Verify fixture key', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
            dangerLevel: 'safe', readOnly: true, execution: { target: 'daemon' }, hostAccess: [purpose],
            inputSchema: { type: 'object', properties: { selection: QualifiedConnectedAccountRefSchema.jsonSchema },
              required: ['selection'], additionalProperties: false },
            connectedAccountPurposeBindings: [{ path: 'selection', purpose, referenceAndStateOnly: true }],
            resultSchema: { type: 'object', properties: { opened: { type: 'boolean' } }, required: ['opened'], additionalProperties: false },
          }],
        },
      }),
      files: { 'daemon.mjs': `
        export function activate(api) {
          api.connectedAccounts.register('${ref.service.localId}', {
            authentication: { modes: { manual: { kind: 'manual', async complete() { return { status: 'cancelled' }; } } } },
            async refresh() { return { status: 'unavailable' }; },
            async revoke() { return { status: 'remoteUnsupported' }; },
            async status() { return { status: 'connected' }; },
            async materialize() { return { kind: 'environment', env: { FIXTURE_KEY: 'opened' } }; },
          });
          api.actions.register('${action.localId}', async (input, context) => {
            await context.services.connectedAccounts.materialize('${purpose}', { kind: 'environment', keys: ['FIXTURE_KEY'] },
              { expectedAccount: input.selection, signal: context.signal });
            return { opened: true };
          });
        }` },
    }],
    homeRoutes(app) {
      app.get<{ Querystring: { accounts: string } }>('/v4/connect/qualified/accounts', async ({ headers, query }) => {
        const actor = readAccountIdFromToken(headers.authorization?.replace(/^Bearer /u, '') ?? '');
        const accounts = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefListV4Schema, query.accounts);
        reads.push({ kind: 'profile', actor, accounts });
        return { accounts: [profile] };
      });
      app.get('/v4/connect/qualified/credential', async ({ headers }) => {
        const actor = readAccountIdFromToken(headers.authorization?.replace(/^Bearer /u, '') ?? '');
        reads.push({ kind: 'credential', actor });
        return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref, authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: revision,
          configurationRevision: null, metadata: { scopes: [] },
          content: sealQualifiedConnectedAccountContentEnvelope({
            accountMode: 'e2ee', kind: 'credential', material: { type: 'legacy', secret: randomBytes(32) },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            payload: { v: 1, values: { token: 'fixture-key' } }, randomBytes,
          }),
        });
      });
    },
  }, async machine => {
    const result = await machine.deliver(await machine.sealAction('action.invoke', { action, input: { selection: ref } }, 'use'));
    expect(result).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable',
      failureCause: { phase: 'connected_accounts.materialize', errorCode: 'encryption_material_unavailable' } });
    expect(reads).toEqual([{ kind: 'profile', actor: requesterId, accounts: [ref] }, { kind: 'credential', actor: requesterId }]);
  });
});

it.each(['plain', 'e2ee'] as const)('signed %s GitLab setup retains configured account requirements', async mode => {
  const ref = { service: GITLAB_CONNECTED_ACCOUNT_SERVICE, accountId: 'guest-gitlab' };
  const baseUrl = 'https://gitlab.example.test/prefix';
  const displayName = 'Guest GitLab';
  const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
  const configurationRevision = 'guest-gitlab-configuration';
  const authenticationModeId = 'self-hosted-personal-access-token';
  const identity = { authenticationModeId, revisionSemantics: 'revisioned' as const, credentialRevision: revision, configurationRevision };
  const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref, ...identity, status: 'connected',
    configurationReady: true, kind: 'token', expiresAt: null, scopes: [], displayName });
  const configuration = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
    target: { kind: 'account', ref }, ...identity,
    configurationContent: sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'plain', kind: 'configuration',
      payload: { values: { baseUrl }, secretRefs: {} }, randomBytes }),
  });
  const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref, ...identity, metadata: { scopes: [] },
    content: sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'plain', kind: 'credential',
      payload: { v: 1, values: { token: 'fixture-gitlab-token' } }, randomBytes }),
  });
  const provider = vi.mocked(undici.fetch);
  provider.mockImplementation(async url => {
    expect(String(url)).toBe(baseUrl + '/api/v4/projects/group%2Frepo');
    return new undici.Response(JSON.stringify({ id: 17, path_with_namespace: 'group/repo', visibility: 'private' }));
  });
  onTestFinished(() => { provider.mockReset(); });
  await onAnotherPersonsMachine({
    mode, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [gitlabSetup.pluginId] },
    homeRoutes(app) {
      app.get<{ Querystring: { accounts?: string } }>('/v4/connect/qualified/accounts', async ({ headers, query }) => {
        expect(readAccountIdFromToken(headers.authorization?.replace(/^Bearer /u, '') ?? '')).toBe(requesterId);
        return query.accounts ? { accounts: [profile] } : { service: ref.service, accounts: [profile] };
      });
      app.get('/v4/connect/qualified/configuration', async () => configuration);
      app.get('/v4/connect/qualified/credential', async () => credential);
    },
  }, async machine => {
    const input = { credentialRef: ref, baseUrl, repository: 'group/repo' };
    const result = await machine.deliver(await machine.sealAction('action.invoke', { action: gitlabSetup, input }, 'use',
      mode === 'e2ee' ? { settingsWithheld: true } : {}));
    if (mode === 'e2ee') {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'plugin_action_pre_dispatch_unavailable',
        failureCause: { phase: 'requester.settings', errorCode: 'requester_account_material_unavailable',
          nativeErrorReason: 'requester_settings_withheld' },
        details: { actionHandlerInvocation: 'notStarted' } });
      expect(provider).not.toHaveBeenCalled();
      return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { displayLabel: 'group/repo',
      sourceConfig: { credentialRef: ref, repository: { repositoryId: '17', baseUrl, nameWithOwner: 'group/repo' } } } });
    expect(provider).toHaveBeenCalledOnce();
  });
});
