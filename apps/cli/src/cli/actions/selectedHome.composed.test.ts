import { once } from 'node:events';
import { createServer } from 'node:http';
import { beforeAll, expect, it, vi } from 'vitest';
import { PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowMutationV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRowMutationV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowMutationV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';

import type { SessionControlJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { configuration, reloadConfiguration } from '@/configuration';
import { updateSettings, writeStoredCredentialsForServerId } from '@/persistence';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { findCompiledActionCliCommand } from './compiledCommands';
import { runCompiledActionCliCommand } from './executeCommand';

const accountId = 'account-on-both-homes';
const resourceId = 'catalog-token';
const secretRef = formatSharedSavedSecretRefV1(resourceId);
const promptRowsPath = '/v1/account/entity-rows/prompt-library';

async function serveHome(name: string, mode: 'plain' | 'e2ee' = 'plain') {
  const identity = `srv_${name}`;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: accountId, session: name, tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.fixture`;
  const instructionsOverride = roleInstructionsFromTextV1(`Instructions from ${name}`);
  const registry = { id: 'catalog-id', title: 'Fixture catalog', format: 'happier-catalog',
    kinds: ['plugin'], url: 'https://catalog.example/catalog.json', enabled: true, addedAt: 1 };
  const entry = SavedSecretCatalogEntryV1Schema.parse({ ref: secretRef, source: 'shared_resource', relationship: 'owner',
    ownerAccountId: accountId, name: 'Catalog token', kind: 'token', revision: 1, materialStatus: 'ready',
    audience: { accounts: [], teams: [], groups: [] },
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } });
  const material = { resourceId, encryptionMode: 'plain', entry, recipientEnvelope: null,
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { v: 1, name: 'Catalog token', kind: 'token', value: 'sample-only' } }) };
  const rows = new Map<string, { revision: number; content: { t: 'plain'; v: unknown } }>();
  const writes = new Map<string, unknown>();
  const accountRequests: string[] = [];
  const unhandled: string[] = [];
  for (const key of PromptLibraryCatalogKeyV1Schema.options) {
    const record = key === 'role-overrides' ? { key, value: { v: 1, overrides: {
      builder: { roleId: 'builder', instructionsOverride },
    } } } : key === 'registry-sources' ? { key, value: { v: 2, disabledSourceIds: [], sources: [registry] } }
      : emptyPromptLibraryRecordV1(key);
    rows.set(`${promptRowsPath}/${key}`, { revision: 1, content: { t: 'plain', v: record } });
  }
  rows.set(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
  rows.set(ACP_CATALOG_ROWS_ROUTE_V1, { revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://fixture');
    const path = url.pathname;
    const send = (payload: unknown, status = 200) => { response.statusCode = status; response.end(JSON.stringify(payload)); };
    if (path === '/') return send({});
    if (path.startsWith('/v1/features')) return send({ features: { teams: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: identity } } });
    accountRequests.push(`${request.method} ${path}`);
    if (request.headers.authorization !== `Bearer ${token}`) return send({ error: 'invalid_fixture_authorization' }, 401);
    if (path === '/v1/account/profile') return send(AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [] }));
    if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === PROFILE_TRANSFER_ROUTE_V1) return send({ status: 'absent' });
    if (path === '/v1/account/encryption') return send({ mode, updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return send({ mode, version: 1, settingsVersion: 7,
      signingKeyFingerprint: null, contentKeyFingerprint: mode === 'e2ee' ? 'a'.repeat(64) : null, updatedAt: 1 });
    if (path === '/v2/account/settings') return send({ version: 7, content: mode === 'e2ee' ? null : { t: 'plain', v: {} } });
    if (path === '/v2/account/settings/history') return send({ snapshots: [] });
    if (mode === 'e2ee' && (path === '/v1/tasks' || path.startsWith('/v1/tasks/'))) {
      return send({ statusCode: 404, error: 'Not Found', message: `Route ${request.method}:${path} not found` }, 404);
    }
    if (path === '/v1/artifacts') {
      const filtered = ['kind', 'kinds', 'unclassified'].some(key => url.searchParams.has(key));
      return send(filtered ? { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } : []);
    }
    if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
      return send({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] });
    }
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return send({ v: 1, rows: [] });
    if (path === '/v1/account/saved-secrets/resources/materials') return send({ resources: [material] });
    if (path === '/v1/account/saved-secrets/resources') return send({ resources: [entry] });
    if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return send({ status: 'ready', revision: 0 });
    if (path === PROFILE_ROWS_ROUTE_V1) return send({ status: 'listed', rows: [], nextCursor: null, complete: true,
      referenceGuardRevision: 0, transferControl: { status: 'absent' }, diagnostics: [] });
    if (path === promptRowsPath) return send({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
      key, ...rows.get(`${promptRowsPath}/${key}`),
    })) });
    const row = rows.get(path);
    if (request.method === 'GET' && row) return send({ status: 'present', ...row });
    const mutationSchema = path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 ? ProviderConnectionsRowMutationV1Schema
      : path === ACP_CATALOG_ROWS_ROUTE_V1 ? AcpCatalogRowMutationV1Schema
      : path === PROFILE_RECORDS_ROUTE_V1 ? ProfileRowMutationV1Schema
      : row && path.startsWith(`${promptRowsPath}/`) ? PromptLibraryRowMutationV1Schema : undefined;
    if (request.method === 'POST' && mutationSchema) {
      let body = '';
      for await (const chunk of request) body += chunk;
      try {
        const mutation = mutationSchema.parse(JSON.parse(body));
        if (mutation.content?.t !== 'plain') return send({ error: 'fixture_requires_plain_content' }, 400);
        const revision = (row?.revision ?? 0) + 1;
        rows.set(path, { revision, content: mutation.content });
        writes.set(path, mutation.content.v);
        return send({ status: 'updated', revision, cursor: revision,
          ...(path === PROFILE_RECORDS_ROUTE_V1 ? { referenceGuardRevision: 0 } : {}) });
      } catch {
        unhandled.push(`invalid POST ${path}`);
        return send({ error: 'invalid_fixture_mutation' }, 400);
      }
    }
    unhandled.push(`${request.method} ${path}`);
    return send({ error: 'missing_fixture_endpoint' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
  return { identity, token, instructionsOverride, writes, accountRequests, unhandled, origin: `http://127.0.0.1:${address.port}`,
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

// Load the command graph before running the Home selection check.
beforeAll(async () => {
  await import('./executeCommandRuntime');
  await import('@/session/actions/createCliActionExecutorFromCredentials');
});

it('uses the explicitly selected saved Home for Provider, Preset, registry, ACP Agent and Role commands', async () => {
  await withTempDir('happier-cli-selected-home-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    const active = await serveHome('active');
    const selected = await serveHome('selected');
    const exitCode = process.exitCode;
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      for (const [id, home] of [['saved-active', active], ['saved-selected', selected]] as const) {
        await seedTestServerProfile({ id, homeId: home.identity, serverUrl: `https://${id}.example.test`, localServerUrl: home.origin });
        await writeStoredCredentialsForServerId(id, { token: home.token, encryption: null, credentialProvenance: 'stored_session' });
      }
      await updateSettings(settings => ({ ...settings, activeServerId: 'saved-active' }));
      reloadConfiguration();
      expect(configuration.activeServerId).toBe('saved-active');
      const run = async (path: readonly string[], input: unknown, args: readonly string[] = []) => {
        const command = findCompiledActionCliCommand(path);
        if (!command) throw new Error(`Missing command ${path.join(' ')}`);
        const output = captureConsoleJsonOutput<unknown>();
        const inputArgs = input === undefined ? [] : ['--input-json', JSON.stringify(input)];
        try {
          await runCompiledActionCliCommand({ command, argv: [...path, ...args, ...inputArgs, '--server-id', 'saved-selected', '--json'] });
          return output.json<SessionControlJsonEnvelope>();
        } finally {
          output.restore();
        }
      };
      expect.soft(await run(['providers', 'connections', 'create_custom'], {
        action: 'createCustom', connectionId: 'selected-provider', savedSecretId: secretRef, enable: false,
        template: normalizeCustomProviderTemplateV1({ name: 'Selected provider', protocol: 'openai-responses',
          baseUrl: 'https://provider.example/v1', credentialStyle: 'bearer', catalog: 'manual' }),
      }), 'Provider command').toMatchObject({ ok: true });
      const preset = await run(['launch_profiles', 'create'], { expectedRevision: 'absent',
        profile: { v: SESSION_PRESET_BODY_VERSION, id: 'selected-preset', name: 'Selected Preset', createdAt: 1, updatedAt: 1 },
      });
      expect.soft(preset, 'Preset command').toMatchObject({ ok: true, data: { status: 'updated' } });
      expect.soft(await run(['registries', 'token'], undefined, ['catalog-id', '--secret', 'Catalog token']), 'registry command')
        .toMatchObject({ ok: true });
      expect.soft(await run(['agents', 'acp', 'backends', 'upsert'], {
        backend: { id: 'selected-agent', name: 'selected-agent', title: 'Selected Agent',
          launch: { kind: 'command', command: 'fixture-agent', args: ['acp'] },
          env: {}, capabilities: { supportsLoadSession: true, supportsModes: 'yes', supportsModels: 'yes',
            supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 1 },
      }), 'ACP command').toMatchObject({ ok: true });
      expect.soft(await run(['roles', 'get'], { roleId: 'builder' }), 'Role command').toMatchObject({
        ok: true, data: { roleId: 'builder', override: { instructionsOverride: selected.instructionsOverride } },
      });
      expect.soft(selected.writes.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toMatchObject({
        connections: [expect.objectContaining({ id: 'selected-provider' })],
      });
      expect.soft(selected.writes.get(PROFILE_RECORDS_ROUTE_V1)).toMatchObject({ id: 'selected-preset' });
      expect.soft(selected.writes.get(`${promptRowsPath}/registry-sources`)).toMatchObject({
        value: { sources: [expect.objectContaining({ id: 'catalog-id', token: { secretRef } })] },
      });
      expect.soft(selected.writes.get(ACP_CATALOG_ROWS_ROUTE_V1)).toMatchObject({
        definitions: [expect.objectContaining({ id: 'selected-agent' })],
      });
      expect.soft(active.accountRequests).toEqual([]);
      expect(selected.unhandled).toEqual([]);
    } finally {
      process.exitCode = exitCode;
      resetActiveAccountSettingsSnapshotForTests();
      env.restore();
      reloadConfiguration();
      await Promise.all([active.close(), selected.close()]);
    }
  });
});

it('presents Settings and Task refusals from a saved sign-in without the current Account key', async () => {
  await withTempDir('happier-cli-pair-again-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    const home = await serveHome('pairing', 'e2ee');
    const exitCode = process.exitCode;
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      await seedTestServerProfile({ id: 'saved-pairing', homeId: home.identity,
        serverUrl: 'https://pairing.example.test', localServerUrl: home.origin });
      await writeStoredCredentialsForServerId('saved-pairing', { token: home.token, encryption: null, credentialProvenance: 'stored_session' });
      await updateSettings(settings => ({ ...settings, activeServerId: 'saved-pairing' }));
      reloadConfiguration();

      const run = async (path: readonly string[], input: unknown, json = false) => {
        const command = findCompiledActionCliCommand(path);
        if (!command) throw new Error(`Missing command ${path.join(' ')}`);
        const output = captureConsoleJsonOutput<unknown>();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        process.exitCode = undefined;
        try {
          await runCompiledActionCliCommand({ command, argv: [...path, '--input-json', JSON.stringify(input),
            '--server-id', 'saved-pairing', ...(json ? ['--json'] : [])], confirmedByPerson: true });
          return { exit: process.exitCode ?? 0, errors: errors.mock.calls.flat().join(' '),
            ...(json ? { envelope: output.json<SessionControlJsonEnvelope>() } : {}) };
        } finally {
          errors.mockRestore();
          output.restore();
        }
      };
      const setting = { anchor: 'account.analytics', value: true };
      expect.soft(await run(['settings', 'set'], setting), 'Settings text')
        .toMatchObject({ exit: 1, errors: expect.stringContaining(PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE) });
      expect.soft(await run(['settings', 'set'], setting, true), 'Settings JSON')
        .toMatchObject({ exit: 1, envelope: { ok: false, error: { code: 'account_settings_locked' } } });

      for (const [command, input] of [['list', {}], ['create', { fields: { title: 'Before pairing' } }]] as const) {
        const human = await run(['tasks', 'internal', command], input);
        expect.soft(human.exit, `Task ${command} exit`).toBe(1);
        expect.soft(human.errors, `Task ${command} text`).toContain('Could not open Account storage');
        expect.soft(await run(['tasks', 'internal', command], input, true), `Task ${command} JSON`)
          .toMatchObject({ exit: 1, envelope: { ok: false, error: { code: 'account_storage_currentness_unavailable' } } });
      }
    } finally {
      process.exitCode = exitCode;
      resetActiveAccountSettingsSnapshotForTests();
      env.restore();
      reloadConfiguration();
      await home.close();
    }
  });
});
