import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterAll, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createActionExecutor, readReviewStartActionResultV1 } from '@happier-dev/protocol/actions';
import { resolveRolesSnapshotV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';

import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readStoredCredentials, writeCredentialsDataKey } from '@/persistence';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createExecutionRunRpcApprovalDeps } from '@/rpc/handlers/executionRuns/createExecutionRunRpcApprovalDeps';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createTestGitScmBackendRegistry, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountSealCurrentnessFixture, createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { createExecutionRunBridgeRuntime } from './createExecutionRunBridgeRuntime';
import { createTestExecutionRunHostRuntime } from './testkit/runtime';

vi.mock('./createExecutionRunBridgeRuntime', () => ({ createExecutionRunBridgeRuntime: vi.fn() }));

afterAll(async () => {
  await pluginReloadController.shutdown({ timeoutMs: 5_000 });
});

it.each([
  { name: 'settles a linked Review with a paired Machine', hasContentRoot: true, terminalBeforeReceipt: false },
  { name: 'reopens the linked failed Run and its typed re-link recovery without the Account root', hasContentRoot: false, terminalBeforeReceipt: false },
  { name: 'keeps the terminal write when it arrives before the creator receives the Run receipt', hasContentRoot: true, terminalBeforeReceipt: true },
])('$name after attached Run failure before native input', async ({ hasContentRoot, terminalBeforeReceipt }) => {
  const machineId = 'review-machine';
  await withConfiguredDaemonTestHome({ prefix: 'happier-encrypted-review-settlement-', machineId }, async ({ homeDir }) => {
    const home = fastify();
    const origin = 'https://encrypted-review.example.test';
    const homeId = 'srv_encrypted_review';
    const accountId = 'review-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(37);
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = deriveAccountContentRootV2(machineKey);
    await seedTestServerProfile({ id: configuration.activeServerId, homeId, serverUrl: origin });
    await writeCredentialsDataKey({ token, machineKey, publicKey, contentRoot });
    const credentials = await readStoredCredentials();
    if (!credentials?.encryption) throw new Error('The owned Machine needs paired Account keys');

    const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
    if (!currentness.contentKeyFingerprint) throw new Error('The encrypted Home needs the paired recipient fingerprint');
    home.addHook('onRequest', async (request, reply) => {
      if (request.headers.authorization === `Bearer ${token}`) return;
      return reply.code(403).send({ error: 'access_denied' });
    });
    const features = registerAccountHomeHttp(home, { accountId, serverId: homeId, encryptionMode: 'e2ee',
      contentKeyFingerprint: currentness.contentKeyFingerprint, sealRecipient: currentness });
    const stored = registerAccountArtifactRoutes(home, accountId, { encryptionMode: 'e2ee' });
    const restore = installAxiosFastifyAdapter({ app: home, origin });
    const readFeatures = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.origin).toBe(origin);
      expect(['/v1/features', '/v1/features/authenticated']).toContain(url.pathname);
      return Response.json(features);
    });
    try {
      await runWithServerHttpBaseUrl(origin, async () => {
        const openRecords = (readCredentials = readStoredCredentials) => {
          const deps = createExecutionRunRpcApprovalDeps({ readCredentials });
          if (!deps.reviewRecords) throw new Error('The attached host must supply its Review record port');
          return deps.reviewRecords({ surface: 'cli', authority: 'present_user' });
        };
        runGit(homeDir, ['init', '--initial-branch=main']);
        const registry = await resolveExecutablePluginRuntimeRegistry({
          happyHomeDir: homeDir, generation: 1, pluginIds: ['happier.scm.backend.git'],
        });
        const adoption = await pluginReloadController.adoptPreparedRuntimeRegistry({
          registry, changedPluginIds: [], durableRevision: pluginReloadController.readCurrentDurableRevision() + 1,
          runningSessionDisposition: 'retainRunningSessions',
        });
        if (!adoption.ok) throw new Error('Review requires the registered Git contribution');

        const parent = createMutableApiSessionClientFixture({
          sessionId: 'encrypted-owner-session',
          metadata: createTestMetadata({ path: homeDir, machineId, work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({
            leadSessionId: 'launcher-session', roles: resolveRolesSnapshotV1({}),
          }) } }),
          serverBinding: { serverId: configuration.activeServerId, serverUrl: origin },
        });
        const { sessionId } = parent;
        const permissionHandler = new ProviderEnforcedPermissionHandler(parent, { logPrefix: '[Encrypted Review fixture]' });
        permissionHandler.setPermissionMode('read-only');
        const requestedService = Promise.withResolvers<void>();
        const releaseService = Promise.withResolvers<void>();
        const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } as const;
        const errorCode = 'plugin_managed_service_establishment_failed';
        const message = 'Managed service setup was refused.';
        // Inject the native provisioner boundary. The Action, Run admission and terminal writer remain real.
        vi.mocked(createExecutionRunBridgeRuntime).mockReturnValue(createTestExecutionRunHostRuntime({
          async provisionRuntime() {
            requestedService.resolve();
            await releaseService.promise;
            throw new PluginError({ code: errorCode, message, failureCause });
          },
        }).runtime);

        const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: registry });
        const scmRegistry = createTestGitScmBackendRegistry();
        const profileCatalog = buildExecutionRunProfileCatalog([], {
          resolveReviewScmScope: request => resolveReviewScmScope({ ...request, registry: scmRegistry }),
        });
        const engineId = 'claude';
        const manager = new ExecutionRunHostBridge({
          cwd: homeDir, happyHomeDir: homeDir, machineId, runtimeAccountId: accountId, parentProvider: engineId,
          sendAcp: async () => {},
          resolveRunReportPolicy: async () => ({ preset: 'important' }),
          resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }),
          sessionInteractionHost: {
            session: parent, machineId, permissionHandler, readOwnerAccountCredentials: async () => credentials,
            readAppliedChildSelection: () => ({ status: 'applied', backendTarget: { kind: 'builtInAgent', agentId: engineId },
              modelId: null, connectedServices: null }),
          },
          reviewComments: createReviewRunCommentService({ cwd: homeDir, scope: { workspace: { machineId, path: homeDir } },
            reviewRecords: { start: input => openRecords().start(input), settle: input => openRecords().settle(input) },
            execute: async () => { throw new Error('No findings before native input'); },
          }),
        });
        try {
          const { executionRunStart, executionRunGet, executionRunCheckProtocolV2 } = createExecutionRunRpcActionDeps({
            manager, context: { sessionId, cwd: homeDir, runtimeAccountId: accountId, serverId: configuration.activeServerId,
              serverUrl: origin, machineId, readPromptCredentials: async () => credentials },
            policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true,
          });
          const creatorRecords = () => openRecords(async () => credentials);
          let terminalWrite: ReturnType<typeof stored.read>;
          const creator = createActionExecutor({
            ...createUnavailableActionTransportDeps(), reviewRecords: creatorRecords,
            reviewEnginesList: async () => ({ items: [{ value: engineId, label: 'Claude' }] }),
            executionRunCheckProtocolV2,
            executionRunStart: async (target, request, options) => {
              const result = await executionRunStart?.(target, request, options);
              // Hold only the receipt at the client's transport boundary. Native Start and
              // the daemon's terminal writer complete through the same path in all cases.
              if (terminalBeforeReceipt) {
                const { runId } = ExecutionRunStartResponseSchema.parse(result);
                const { reviewId } = ReviewRoundBindingV1Schema.parse(
                  request.intentInput && typeof request.intentInput === 'object'
                    && 'reviewRound' in request.intentInput ? request.intentInput.reviewRound : null,
                );
                releaseService.resolve();
                await manager.waitForTerminal(runId);
                terminalWrite = stored.read(reviewId);
              }
              return result;
            },
          });
          // The creator keeps its paired credential, while the Machine has only
          // its bearer and Machine key for the terminal writer.
          if (!hasContentRoot) await writeCredentialsDataKey({ token, machineKey, publicKey });
          const input = ReviewStartInputSchema.parse({ sessionId, scope: 'repository', instructions: 'Review the code.',
            reviewers: [{ kind: 'engine', engineId }],
          });
          const started = await creator.execute('review.start', input, { surface: 'cli', authority: 'present_user',
            defaultSessionId: sessionId, defaultSessionMachineId: machineId,
            serverId: configuration.activeServerId, runtimeAccountId: accountId,
          });
          const receipt = readReviewStartActionResultV1(started, input);
          if (receipt.kind !== 'native' || !receipt.reviewRound || !receipt.runs[0]) {
            throw new Error(`The creator did not admit a Review Run: ${JSON.stringify(started)}`);
          }
          const { reviewId, roundOrdinal } = receipt.reviewRound;
          const { runId } = receipt.runs[0];
          const before = stored.read(reviewId);
          expect(before).toMatchObject({ encryptionMode: 'e2ee', access: 'owner' });
          expect(before?.body).not.toContain(engineId);
          if (terminalBeforeReceipt) {
            expect(terminalWrite).toBeDefined();
            expect(before).toEqual(terminalWrite);
          } else {
            await Promise.race([requestedService.promise, manager.waitForTerminal(runId)]);
            expect(await executionRunGet?.(sessionId, { runId })).toMatchObject({ run: { status: 'running' } });
            const startingRound = (await creatorRecords().read(reviewId))?.rounds.find(candidate => candidate.ordinal === roundOrdinal);
            expect.soft(startingRound).toMatchObject({ state: 'running', runs: [{ kind: 'execution', runId, machineId, sessionId }] });
            releaseService.resolve();
            await manager.waitForTerminal(runId);
            if (!hasContentRoot) expect(stored.read(reviewId)).toEqual(before);
          }
          const round = (await creatorRecords().read(reviewId))?.rounds.find(candidate => candidate.ordinal === roundOrdinal);
          expect.soft(round).toMatchObject({ runs: [{ kind: 'execution', runId, machineId, sessionId }] });
          expect(round?.state).toBe(hasContentRoot ? 'failed' : 'running');
          const observed = await executionRunGet?.(sessionId, { runId });
          expect(observed).toMatchObject({ run: { runId, status: 'failed',
            error: { code: errorCode, message, failureCause,
              ...(!hasContentRoot ? { runtimeIssueV1: { code: 're_link_required' } } : {}) },
          } });
        } finally {
          releaseService.resolve();
          await manager.dispose();
          await parent.close();
        }
      });
    } finally {
      readFeatures.mockRestore();
      restore();
      await home.close();
    }
  });
});
