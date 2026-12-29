import { expect, it, vi } from 'vitest';
import { buildQualifiedPluginContributionKey, FeaturesResponseSchema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE, OPENAI_SELECTED_API_KEY_ENV } from '@happier-dev/plugin-sdk/connected-accounts';

import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { isValidConnectedServiceRunMaterializeToken } from '@/daemon/connectedServices/runs/capabilityToken';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { withConfiguredDaemonTestHome, writeDaemonStateFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';

import { withRecordedKiloEngine } from './acp';
import { createRunParentSession, resolveRunEngine } from './host';

const modelId = 'openai/gpt-5.4';
const pool = { v: 2, bindingsByServiceId: {
  [buildQualifiedPluginContributionKey(OPENAI_CONNECTED_ACCOUNT_SERVICE)]: {
    source: 'connected', selection: 'group', groupId: 'fixture-openai-pool',
  },
} } as const;
const features = FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } });

const cases = [
  { title: 'inherits the model', modelOverride: undefined, runClass: 'bounded', rejectsModel: false },
  { title: 'accepts the same explicit model', modelOverride: modelId, runClass: 'bounded', rejectsModel: false },
  { title: 'retains the connected account for a long-lived Run', modelOverride: undefined, runClass: 'long_lived', rejectsModel: false },
  { title: 'reports when the selected account cannot serve a model', modelOverride: 'openai/unavailable', runClass: 'bounded', rejectsModel: true },
] as const;

it.each(cases)('Kilo $title', ({ modelOverride, runClass, rejectsModel }) =>
  withConfiguredDaemonTestHome({
    prefix: 'kilo-connected-run', env: { HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '1' },
  }, async ({ homeDir }) => {
    const controlToken = 'fixture-daemon';
    const selectedKey = 'fixture-openai-pool-first-key';
    const machineId = 'fixture-machine';
    const materialized: unknown[] = [];
    const requests: unknown[] = [];
    const app = createDaemonControlApp({
      getChildren: () => [], machineId, controlToken, stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown() {}, onHappySessionWebhook() {},
      verifyRunMaterializeToken: provided => isValidConnectedServiceRunMaterializeToken(provided, controlToken),
      // The loopback daemon stands in for the account vault. The Run and the Kilo plugin build their actual launch.
      materializeConnectedServicesForExecutionRun: async input => {
        materialized.push({ connectedServices: input.connectedServices, modelId: input.modelId });
        const { runId, activationId, agentId, connectedServices } = input;
        return { ok: true, activationId, env: { [OPENAI_SELECTED_API_KEY_ENV]: selectedKey },
          producedConnectedAccountPurposes: ['openai-api-key'], connectedServicesBindings: connectedServices,
          registration: { v: 1, activationId, runKey: runId, agentId, materializationKey: runId,
            connectedServicesBindings: pool, connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null } };
      },
      checkConnectedServicesGenerationForExecutionRun: async () => ({ ok: true, current: true }),
      releaseConnectedServicesForExecutionRun: async () => ({ ok: true, released: true }),
    });
    // The native executable is a wire stand-in. Read the upstream it would use without contacting a vendor.
    const readConfiguredUpstream = (env: Readonly<Record<string, string | undefined>>) => {
      const config = JSON.parse(env.KILO_CONFIG_CONTENT ?? '{}');
      const [provider, ...model] = (config.model ?? '').split('/');
      const options = config.provider?.[provider]?.options;
      return options
        ? { address: options.baseURL, apiKey: env[options.apiKey.slice(5, -1)], model: model.join('/') }
        : { address: 'https://ai-gateway.kilo.ai', apiKey: 'fixture-gateway-key' };
    };
    const withKilo = withRecordedKiloEngine(env => {
      const upstream = readConfiguredUpstream(env);
      requests.push(upstream);
      if (rejectsModel && 'model' in upstream) return [{ error: { code: -32602, message: 'The selected account does not offer this model.',
        data: { reason: 'model_not_found' } } }];
      return [
        { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished.' } } },
        { stopReason: 'end_turn' },
      ];
    }, env => {
      if (runClass === 'long_lived') requests.push(readConfiguredUpstream(env));
      return JSON.parse(env.KILO_CONFIG_CONTENT ?? '{}').model;
    });
    const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.kilo'] } });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('The fixture daemon has no port');
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: process.pid, httpPort: address.port, controlToken });
      await withKilo(async engine => {
        const { session, permissionHandler } = createRunParentSession(engine);
        if (runClass === 'long_lived') {
          // Stand in for the Session server that accepts the initial Pending input.
          session.enqueueSessionUserMessageWithDisposition = async ({ localId }) => ({ status: 'accepted', localId });
        }
        const { agent, profileCatalog, engineRegistry } = await resolveRunEngine(engine);
        if (!agent.identity) throw new Error('Kilo identity is unavailable');
        const backendTarget = { kind: 'agent', identity: agent.identity } as const;
        const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
        let host: ExecutionRunHostBridge | undefined;
        const registration = registerExecutionRunRpcHandlers(rpc, {
          sessionId: session.sessionId, machineId, serverId: configuration.activeServerId, parentProvider: 'kilo', cwd: engine.cwd,
          runtimeAccountId: 'fixture-account', sendAcp: async () => {},
          sessionInteractionHost: { session, permissionHandler, machineId,
            readAppliedChildSelection: async () => ({ status: 'applied', backendTarget, modelId, connectedServices: pool }) },
          resolveExecutionRunProfileCatalog: async () => ({ profileCatalog, engineRegistry }),
          getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
          resolveRunReportPolicy: async () => ({ preset: 'important' }),
          onManagerCreated: created => { host = created; },
        });
        try {
          const started = await rpc.invokeLocal(EXECUTION_RUN_START_ACTION_ID_V1, {
            sessionId: session.sessionId, intent: 'agent', backendTarget,
            instructions: 'Inspect the build.',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass, ioMode: 'request_response',
            notifyParentOnCompletion: false, ...(modelOverride ? { modelId: modelOverride } : {}),
          }, { verifiedPeerAuthority: 'present_user' });
          const result = ExecutionRunStartResponseSchema.safeParse(started);
          if (!result.success) throw new Error(`The Run did not start: ${JSON.stringify(started)}`);
          const { runId } = result.data;
          if (runClass === 'bounded') {
            await host?.waitForTerminal(runId);
            const state = host?.getPublic(runId);
            expect(state, JSON.stringify(state?.error)).toMatchObject(rejectsModel
              ? { status: 'failed', error: { runtimeIssueV1: { failureCause: {
                  code: 'provider_model_not_found', failureReason: 'model_selection_invalid',
                } } } }
              : { status: 'succeeded' });
          } else {
            await vi.waitFor(() => expect(requests, JSON.stringify(host?.getPublic(runId)?.error)).toHaveLength(1));
          }
          const expectedModel = modelOverride ?? modelId;
          expect(materialized).toEqual([{ connectedServices: pool, modelId: expectedModel }]);
          expect(requests).toEqual([{ address: 'https://api.openai.com/v1', apiKey: selectedKey, model: expectedModel }]);
        } finally {
          registration.dispose();
          await host?.dispose();
        }
      });
    } finally {
      await app.close();
      await plugins.dispose();
    }
  }), 30_000);
