import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import axios from 'axios';
import { build } from 'esbuild';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import {
  createDaemonExternalActionContributedDefinitionLister,
  createDaemonExternalActionContributedInvoker,
} from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import * as persistence from '@/persistence';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { serializeCanonicalPluginManifest } from '@/plugins/manifest/serialize';
import { createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

import { APP_MAP_ACTION_IDS } from '../../../../../packages/plugins/qa/src/appMapActionIds';
import { manifest as qaManifest } from '../../../../../packages/plugins/qa/src/manifest';
import { createPackedTestConnectedAccountsRuntime } from './packedTestConnectedAccounts';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';

const failedReads = vi.hoisted(() => new Set<string>());
vi.mock('fs/promises', async importOriginal => {
  const filesystem = await importOriginal<typeof import('fs/promises')>();
  return {
    ...filesystem,
    open: async (...args: Parameters<typeof filesystem.open>) => {
      if (typeof args[0] === 'string' && failedReads.has(args[0])) {
        throw Object.assign(new Error('Disk read failed'), { code: 'EIO' });
      }
      return filesystem.open(...args);
    },
  };
});

it('reads the guest’s current Project catalog and refuses it after the row is withdrawn', async () => {
  vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
  const root = await mkdtemp(join(tmpdir(), 'happier-qa-app-map-'));
  onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
  const checkoutRoot = join(root, 'ledger');
  const pages = join(checkoutRoot, APP_FEATURE_PAGE_FOLDER);
  await mkdir(pages, { recursive: true });
  await writeFile(join(pages, 'import.md'), '# Import payments\n\n![Picture](import.png)\n');
  await writeFile(join(pages, 'import.png'), Buffer.from('iVBORw0KGgo=', 'base64'));
  await writeFile(join(pages, 'broken.md'), 'No title here.\n');

  const failedPage = APP_FEATURE_PAGE_FOLDER + '/disk-error.md';
  await writeFile(join(checkoutRoot, failedPage), '# Disk error\n');
  const failedPath = await realpath(join(checkoutRoot, failedPage));
  failedReads.add(failedPath);
  onTestFinished(() => { failedReads.delete(failedPath); });
  const checkout = await openLocalWorktreeCheckout({ rootPath: checkoutRoot, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!checkout) throw new Error('Expected the test checkout');
  await expect(checkout.readFiles([APP_FEATURE_PAGE_FOLDER + '/import.md', failedPage])).rejects.toMatchObject({ code: 'EIO' });

  const serverId = configuration.activeServerId;
  const serverHttpBaseUrl = 'https://qa-map-owner.test';
  const accountId = 'account-ledger';
  const machineId = 'machine-ledger';
  const workspaceId = 'workspace-ledger';
  const custodianAccountId = 'account-machine-owner';
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({
    token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.fixture`,
    encryption: null,
  });
  const target = { kind: 'machine', machineId, project: { machineId, directory: checkoutRoot, workspaceRefId: workspaceId } } as const;
  const action = { pluginId: qaManifest.id, localId: APP_MAP_ACTION_IDS.read };
  const catalogInput = { action, input: { workspaceId, machineId } };
  const pictureInput = { action, input: { workspaceId, machineId, pictures: ['import', 'broken'] } };
  const cipher = createProjectAccountRowCipherV1({
    mode: 'e2ee', material: { type: 'contentRoot', contentRoot: randomBytes(32) },
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }), randomBytes,
  });
  const plain = createPlainProjectAccountRefRow({
    id: workspaceId, serverId, machineId, rootPath: checkoutRoot, createdAtMs: 1, projectKey: 'ledger-project',
  });
  if (plain.content?.t !== 'plain') throw new Error('Expected the Project fixture payload');
  const row = { ...plain, content: cipher.seal(plain.content.v) };
  let rows: readonly unknown[] = [];
  const releaseOrigin = publishServerHttpRuntimeOrigin(serverHttpBaseUrl, 'https', undefined, serverId);
  onTestFinished(releaseOrigin);
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const availability = readBundledPluginAvailabilityHttpFixture(new URL(String(url)).pathname, body);
    if (availability !== undefined) return { status: 200, data: availability };
    expect(config?.headers?.Authorization).toBe('Bearer requester-fixture');
    return projectAccountRowsReadHttpResponse(rows, String(url), body);
  });
  const authorize = (requestId: string, input: typeof catalogInput) => {
    const proof = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'verified-fixture',
      binding: {
        accountId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'e2ee', serverIdentityId: serverId, machineId, installationId: 'ledger-installation',
        actionId: 'action.invoke', requestId, admittedMachineRole: 'use', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
      },
    });
    return {
      ...proof,
      requesterAccountProjection: {
        serverId, accountId, accountEncryptionMode: 'e2ee' as const, projectAccountRowCipher: cipher,
        isCurrent: async () => true, readArtifact: async () => null,
      },
      requesterHttpProjection: {
        serverId, serverIdentityId: serverId, serverHttpBaseUrl, accountId,
        isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: 'Bearer requester-fixture' }),
      },
    };
  };

  const qaSource = resolve(import.meta.dirname, '../../../../../packages/plugins/qa');
  const pluginRoot = join(root, 'qa');
  const manifest = normalizePluginManifestV2(qaManifest);
  const manifestPath = join(pluginRoot, '.happier-plugin/plugin.json');
  const daemonEntry = qaManifest.entrypoints?.daemon;
  if (!daemonEntry) throw new Error('The QA manifest must declare its daemon module');
  const daemonPath = join(pluginRoot, daemonEntry);
  const files = (qaManifest.contributes.resources ?? []).flatMap(resource =>
    'path' in resource && typeof resource.path === 'string' ? [resource.path] : [],
  );
  for (const relativePath of [...files, 'skills/qa-test-data/SKILL.md']) {
    const destination = join(pluginRoot, relativePath);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, await readFile(join(qaSource, relativePath)));
  }
  await mkdir(dirname(manifestPath), { recursive: true });
  await writeFile(manifestPath, serializeCanonicalPluginManifest(manifest));
  await build({
    entryPoints: [join(qaSource, 'src/index.ts')], outfile: daemonPath,
    bundle: true, format: 'cjs', platform: 'node', conditions: ['happier-source'],
  });

  const happyHomeDir = join(root, 'home');
  await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId: manifest.id, manifestVersion: manifest.version });
  const controller = createPluginReloadController({ happyHomeDir });
  const owner = createDaemonPluginRuntimeOwner({
    happyHomeDir, reloadController: controller, staleCandidateCleanup: 'disabled',
    connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId: manifest.id }).owner,
    resolveCurrentMachineId: () => machineId,
    openWorktreeCheckout: ({ rootPath, signal }) => openLocalWorktreeCheckout({ rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY, signal }),
  });
  onTestFinished(async () => { await owner.changeService.shutdown(); await controller.shutdown(); });
  await owner.initialize();
  expect(controller.getState().activeRegistry?.pluginDiagnosticsByPluginId[manifest.id] ?? []).toEqual([]);
  const list = createDaemonExternalActionContributedDefinitionLister({ tryAcquireRuntimeRegistryLease: controller.tryAcquireRuntimeRegistry });
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    listContributedActionDefinitions: list,
    readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
    invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: () => controller.acquireRuntimeRegistry() }),
  });
  const read = (requestId: string, input: typeof catalogInput = catalogInput) => {
    const context: ActionExecutorContext = {
      surface: 'plugin', mountedHostedUiAction: true, authority: 'present_user',
      actionCaller: { kind: 'plugin', pluginId: manifest.id, contributionLocalId: 'qa', originSurface: 'ui' },
      serverId, serverIdentityId: serverId, actionRequestId: requestId,
      externalActionTarget: target, externalActionExecutionAuthorization: authorize(requestId, input),
      signExternalActionApprovalInput: () => { throw new Error('Read-only QA should not create an approval'); },
    };
    return executor.execute('action.invoke', input, context);
  };
  const noCheckout = { ok: true, result: { state: 'unavailable', reason: 'no_checkout' } };
  await expect(read('before-project-grant')).resolves.toMatchObject(noCheckout);

  rows = [row];
  const outcome = await read('with-project-grant');
  expect(outcome, JSON.stringify(outcome)).toMatchObject({
    ok: true, result: { state: 'ready', unreadable: 2, unreadableFiles: expect.arrayContaining(['broken.md', 'disk-error.md']),
      pages: [{ name: 'import', title: 'Import payments' }] },
  });
  expect(outcome).not.toHaveProperty('result.pages.0.text');
  const pictures = await read('pictures-with-project-grant', pictureInput);
  expect(pictures, JSON.stringify(pictures)).toMatchObject({
    ok: true, result: { state: 'ready', unreadable: 0, pages: [],
      pictures: [{ name: 'import', pngBase64: 'iVBORw0KGgo=' }] },
  });

  rows = [{ ...row, revision: row.revision + 1, content: null }];
  await expect(read('after-project-withdrawal')).resolves.toMatchObject(noCheckout);
  await expect(readFile(join(pages, 'import.md'), 'utf8')).resolves.toContain('# Import payments');
}, 90_000);
