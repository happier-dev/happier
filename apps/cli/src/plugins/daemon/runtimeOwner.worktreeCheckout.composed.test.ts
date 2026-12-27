import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { configuration } from '@/configuration';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import * as persistence from '@/persistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createPackedTestConnectedAccountsRuntime } from './packedTestConnectedAccounts';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { createWorktreeReadTransferHost } from '@/transfers/worktreeReadTransfer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('daemon plugin runtime owner worktree checkout composition', () => {
  it.each([
    { name: 'admits a checkout and opens a transfer at boot and after registry replacement', reader: 'transfer' },
    { name: 'reads a checkout as the person who asked', reader: 'member', files: [null, 'hello from requester checkout'] },
    { name: 'returns no files for a checkout unavailable to the requester', reader: 'unavailable', files: null },
    { name: 'reads as the computer owner and keeps a missing file in position', reader: 'owner', files: [null, 'hello from admitted checkout'] },
  ] as const)('$name', async scenario => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');

    const root = await mkdtemp(join(tmpdir(), 'happier-daemon-worktree-checkout-'));
    const happyHomeDir = join(root, 'home');
    const pluginRoot = join(root, 'plugin');
    const checkoutRoot = join(root, 'checkout');
    const pluginId = 'acme.daemon-worktree-checkout';
    const machineId = 'machine-checkout-1';
    const workspaceId = 'ws-checkout-1';
    const custodianAccountId = 'account-checkout-1';
    const requesterId = scenario.reader === 'member' || scenario.reader === 'unavailable'
      ? 'account-checkout-guest' : custodianAccountId;
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(scenario.reader === 'transfer' ? null : {
      token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.fixture`,
      encryption: null,
    });
    const serverId = configuration.activeServerId;
    const actionId = buildQualifiedPluginContributionKey({ pluginId, localId: 'read-repo' });
    const target = { kind: 'machine' as const, machineId };
    const releaseOrigin = publishServerHttpRuntimeOrigin('https://worktree-owner.test', 'https', undefined, serverId);

    const projectKey = 'checkout-project';
    const ref = { id: workspaceId, serverId, machineId, rootPath: checkoutRoot, createdAtMs: 1, projectKey };
    const rows = [createPlainProjectAccountRefRow(ref)];
    const input = {
      workspaceId,
      machineId,
      ...(scenario.reader === 'transfer' ? {} : { checkout: { workspace: workspaceAddressFromRefV1(ref), projectKey } }),
    };
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const availability = readBundledPluginAvailabilityHttpFixture(new URL(String(url)).pathname, body);
      return availability === undefined
        ? projectAccountRowsReadHttpResponse(rows, String(url), body)
        : { status: 200, data: availability };
    });

    const requestId = 'req-worktree-checkout-1';
    const proof = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'verified-fixture',
      binding: {
        accountId: requesterId,
        custodianAccountId,
        authentication: { kind: 'account', tokenEpoch: 0 },
        accountEncryptionMode: 'plain',
        serverIdentityId: serverId,
        machineId,
        installationId: 'install-1',
        actionId,
        requestId,
        admittedMachineRole: scenario.reader === 'owner' ? 'manage' : 'use',
        target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
          v: 1,
          requestId,
          target,
          input,
        }),
      },
    });
    const authorization = {
      ...proof,
      requesterAccountProjection: {
        serverId,
        accountId: requesterId,
        accountEncryptionMode: 'plain' as const,
        projectAccountRowCipher: createProjectAccountRowCipherV1({
          mode: 'plain',
          material: null,
          randomBytes: (bytes) => new Uint8Array(bytes),
        }),
        isCurrent: async () => true,
        readArtifact: async () => null,
      },
      requesterHttpProjection: {
        serverId,
        serverIdentityId: serverId,
        serverHttpBaseUrl: 'https://worktree-owner.test',
        accountId: requesterId,
        isCurrent: async () => true,
        createRequestHeaders: async () => ({ Authorization: 'Bearer requester-token' }),
      },
    };

    const openedCleanups: Array<() => Promise<void> | void> = [];
    const transferStore = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const worktreeReadTransfers = createWorktreeReadTransferHost(transferStore);
    const openWorktreeCheckout = vi.fn<NonNullable<Parameters<typeof createDaemonPluginRuntimeOwner>[0]['openWorktreeCheckout']>>(
      async ({ rootPath, context, signal, retainCleanup }) => {
        expect(context.externalActionExecutionAuthorization).toBe(authorization);
        const dispose = vi.fn(async () => undefined);
        openedCleanups.push(dispose);
        return await worktreeReadTransfers.open({ context, signal, retainCleanup: retainCleanup!,
          async open(transferSignal, transferCleanup) {
            transferCleanup({ dispose });
            return openLocalWorktreeCheckout({ rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY, signal: transferSignal });
          },
        });
      },
    );

    const requesterRoot = join(root, 'requester-checkout');
    const requesterPath = (path: string) => join(requesterRoot, relative(checkoutRoot, path));
    const requesterSource = {
      ...localWorkspaceSource,
      stat: (path: string) => localWorkspaceSource.stat(requesterPath(path)),
      readFile: (path: string) => localWorkspaceSource.readFile(requesterPath(path)),
    };
    const controller = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({
      happyHomeDir,
      staleCandidateCleanup: 'disabled',
      reloadController: controller,
      connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      resolveCurrentMachineId: () => machineId,
      worktreeReadTransfers,
      openWorktreeCheckout,
      async resolveRequesterWorkspaceReader() {
        return {
          kind: 'member',
          async read(workspace, read) {
            if (scenario.reader === 'unavailable') {
              throw createActionExecuteFailureError({
                ok: false, errorCode: 'project_workspace_unavailable', error: 'project_workspace_unavailable',
              });
            }
            expect(workspace.rootPath).toBe(checkoutRoot);
            return runWithWorkspaceSource(requesterSource, read);
          },
        };
      },
    });

    const invoke = () =>
      executeContributedAction({
        runtimeRegistry: controller.getState().activeRegistry!,
        actionId,
        input,
        approvalContext: {
          surface: 'ui',
          authority: 'present_user',
          actionCaller: { kind: 'host' },
          externalActionTarget: target,
          externalActionExecutionAuthorization: authorization,
        },
        context: { surface: 'ui' },
      });

    try {
      await mkdir(checkoutRoot, { recursive: true });
      await writeFile(join(checkoutRoot, 'README.md'), 'hello from admitted checkout', 'utf8');
      await mkdir(requesterRoot, { recursive: true });
      await writeFile(join(requesterRoot, 'README.md'), 'hello from requester checkout', 'utf8');
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await writeFile(
        join(pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify(
          createPluginManifestV2Fixture({
            id: pluginId,
            activation: { events: [{ kind: 'startup' }] },
            hostAccess: {
              required: [
                {
                  id: 'checkout',
                  reason: 'Read files from the admitted checkout',
                  capability: 'filesystem',
                  scope: { access: ['read'], locations: [{ root: 'workspace' }] },
                },
              ],
            },
            contributes: {
              actions: [
                {
                  id: 'read-repo',
                  title: 'Read repo file',
                  scopes: ['global'],
                  surfaces: ['ui'],
                  placementBindings: ['detailsPanel'],
                  dangerLevel: 'safe',
                  execution: { target: 'daemon' },
                  hostAccess: ['checkout'],
                  inputSchema: {
                    type: 'object',
                    properties: {
                      workspaceId: { type: 'string' }, machineId: { type: 'string' }, checkout: { type: 'object' },
                    },
                    required: ['workspaceId', 'machineId'],
                    additionalProperties: false,
                  },
                  resultSchema: {
                    type: 'object',
                    properties: { content: { type: 'string' } },
                    required: ['content'],
                    additionalProperties: false,
                  },
                },
              ],
            },
          }),
        ),
        'utf8',
      );
      await writeFile(
        join(pluginRoot, 'daemon.mjs'),
        `export function activate(api) {
          api.actions.register('read-repo', async (input, ctx) => {
            if (input.checkout) {
              const files = await ctx.services.worktreeEnvironment.readFiles({
                ...input.checkout, paths: ['missing.md', 'README.md'],
              });
              return { content: JSON.stringify(files?.map(file => file === undefined ? null : Buffer.from(file).toString('utf8')) ?? null) };
            }
            const admit = ctx.services?.worktreeEnvironment?.admitCheckout;
            if (!admit) throw Object.assign(new Error('checkout admission unavailable'), { code: 'source_unavailable' });
            const checkout = await admit({ workspaceId: input.workspaceId, machineId: input.machineId, access: 'read' });
            if (!checkout) throw Object.assign(new Error('checkout not admitted'), { code: 'source_unavailable' });
            const [readme] = await checkout.readFiles(['README.md']);
            const transfer = await checkout.openReadTransfer({ paths: ['README.md'] });
            const range = await ctx.services.worktreeEnvironment.readTransfer({ id: transfer.id, path: 'README.md', offset: 0, length: readme.length });
            await ctx.services.worktreeEnvironment.closeTransfer(transfer);
            return { content: Buffer.from(range.bytes).toString('utf8') };
          });
        }`,
        'utf8',
      );
      await seedCurrentLocalPathPluginFixture({
        happyHomeDir,
        pluginRoot,
        pluginId,
        manifestVersion: '1.0.0',
        devWatch: false,
      });

      await owner.initialize();
      expect(controller.getState().activeRegistry?.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);

      const initialResult = await invoke();
      if (scenario.reader !== 'transfer') {
        expect(initialResult, JSON.stringify(initialResult)).toMatchObject({
          matched: true,
          result: { ok: true, result: { content: JSON.stringify(scenario.files) } },
        });
        return;
      }
      expect(initialResult, JSON.stringify(initialResult)).toMatchObject({
        matched: true,
        result: { ok: true, result: { content: 'hello from admitted checkout' } },
      });
      expect(openWorktreeCheckout).toHaveBeenCalledTimes(1);
      expect(openedCleanups[0]).toHaveBeenCalledTimes(1);

      // Registry replacement via changeService must retain openWorktreeCheckout wiring.
      const initialRegistry = controller.getState().activeRegistry;
      expect(
        await owner.changeService.requestPluginChange({ kind: 'setUpdatePolicy', pluginId, policy: 'pinned' }),
      ).toMatchObject({ kind: 'committed', pluginId });
      expect(controller.getState().activeRegistry).not.toBe(initialRegistry);

      const postReloadResult = await invoke();
      expect(postReloadResult, JSON.stringify(postReloadResult)).toMatchObject({
        matched: true,
        result: { ok: true, result: { content: 'hello from admitted checkout' } },
      });
      expect(openWorktreeCheckout).toHaveBeenCalledTimes(2);
      expect(openedCleanups[1]).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      releaseOrigin();
      await owner.changeService.shutdown();
      await controller.shutdown();
      await transferStore.dispose();
      await rm(root, { recursive: true, force: true });
    }
  }, 90_000);
});
