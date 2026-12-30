import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveCliVoicePromptPreparation } from '@/agent/prompts/library/resolveCliVoicePromptStackBlocks';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createRunnerExecutionRunProviderLaunchServices } from '@/daemon/agentRuntime/runnerExecutionRunProviderLaunch';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { createDaemonQualifiedRequestAuthCallbacks } from '@/daemon/connectedServices/requestAuth/createDaemonQualifiedRequestAuthCallbacks';
import { resolveRunnerAgentSessionDescriptorForLease } from '@/daemon/spawn/prepareAgentRuntimeSessionBridge';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { readExecutionRunFactoryBinding } from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

it('retains the starter’s direct Voice payer after close and answers new input after a fresh start', { timeout: 60_000 }, async () => {
  await withConfiguredDaemonTestHome({ prefix: 'direct-voice-payer-' }, async ({ homeDir }) => {
    const payer = 'starter-voice-account';
    const serviceId = buildQualifiedPluginContributionKey({ pluginId: 'acme.shared-registry', localId: 'accounts' });
    const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
    const modelId = 'example';
    const turns: Array<{ payer: string; input: unknown }> = [];
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected request in the Voice payer fixture'); };
    const requestAuth = createConnectedAccountRequestAuthService({
      ...createDaemonQualifiedRequestAuthCallbacks({}), refreshAfterAuthFailure: unexpected, reportQuotaFailure: unexpected,
    });
    let authenticate: NonNullable<Awaited<ReturnType<typeof createManagedRunLaunchFixture>>['gateway']>['requestAuthRegistry']['authenticate'];
    const upstream = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const subject = authenticate(request.headers['x-fixture-capability']);
      const material = subject ? await requestAuth.lookupRequestAuth({ subject, purpose }).catch(() => null) : null;
      if (!material) { response.writeHead(403).end(); return; }
      const payload = JSON.parse(body);
      turns.push({ payer: material.credentialContext.account.accountId, input: payload.input });
      const text = `Voice reply ${turns.length}.`;
      const events = [{ type: 'response.output_text.delta', delta: text },
        { type: 'response.completed', response: { output: [
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
        ] } }];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    try {
      const address = upstream.address();
      if (!address || typeof address === 'string') throw new Error('Expected the upstream fixture listener');
      const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
        physicalGateway: true, controller: pluginReloadController, sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: `http://127.0.0.1:${address.port}/responses`,
        connectedAccountModels: [{ id: modelId, name: 'Example' }],
      });
      const providerResources = createProviderLaunchResourceScope();
      try {
        const { gateway } = fixture;
        if (!gateway) throw new Error('Expected the managed Provider gateway');
        authenticate = gateway.requestAuthRegistry.authenticate;
        const sessionId = 'voice-parent';
        const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: homeDir }),
          overrides: { enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: true }),
            enqueueUserTextMessageCommitted: async () => ({ persisted: true, delivered: true }) },
        });
        const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Direct Voice fixture]' });
        const parent = { kind: 'builtInAgent', agentId: 'codex' } as const;
        const connectedServices = { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'profile', profileId: payer },
        } } as const;
        const backendTarget = { kind: 'builtInAgent', agentId: fixture.agentId } as const;
        const createBridge = () => new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: homeDir, happyHomeDir: homeDir,
          machineId: fixture.machineId, runtimeAccountId: 'account', sendAcp: async () => {},
          resolveAccountSettingsSnapshot: async () => fixture.snapshot, resolveProvidersFeatureEnabled: () => true,
          resolveRunReportPolicy: async () => ({ preset: 'important' }),
          resolveExecutionRunProfileCatalog: async () => {
            const snapshot = await acquireExecutionRunRuntimeSnapshot({ sessionId, machineId: fixture.machineId });
            const lease = snapshot.runtimeRegistryLease;
            try {
              const descriptor = await resolveRunnerAgentSessionDescriptorForLease({ target: readBackendTargetRefV2(backendTarget), lease });
              const registration = lease.registry.agentRuntimesByAgentId.get(fixture.agentId);
              const binding = registration && readExecutionRunFactoryBinding(registration);
              if (!descriptor || !binding) throw new Error('Expected the admitted Voice Agent descriptor');
              const providerLaunch = createRunnerExecutionRunProviderLaunchServices({
                agent: { descriptor, binding }, backendTarget, runtimeRegistryLease: lease,
                retainCleanup: providerResources.register,
                resolvePreparation: async request => ({ providerAccountId: 'account', machineId: fixture.machineId,
                  happyHomeDir: homeDir, featureEnabled: true, accountSettingsSnapshot: fixture.snapshot,
                  resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
                  readCurrentnessRefusal: async () => bridge.get(request.runId)?.status === 'running' ? null : 'run_snapshot_retired',
                }),
              });
              return { ...snapshot, providerLaunch };
            } catch (error) {
              await snapshot.release();
              throw error;
            }
          },
          resolveVoicePromptPreparation: args => resolveCliVoicePromptPreparation({ ...args,
            sessionMetadata: session.getMetadataSnapshot(), accountEntries: [], profileEntries: [], projectEntries: [],
            directory: args.workingDirectory ?? undefined,
          }),
          sessionInteractionHost: { session, machineId: fixture.machineId, permissionHandler,
            readAppliedChildSelection: () => ({ status: 'applied', backendTarget: parent, modelId, connectedServices,
              modelSelection: { source: 'connected_account', purpose, endpointTemplateId: 'api',
                agentTargetKey: buildBackendTargetKeyV2(readBackendTargetRefV2(parent)), modelId },
            }),
          },
        });
        const start = { sessionId, intent: 'voice_agent', backendTarget: { kind: 'agent', identity: { pluginId: 'acme.managed-run', localId: 'agent' } },
          instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          bootstrapMode: 'none', initialContextMode: 'first_turn', commitIsolation: false, commitModelId: 'default',
        } as const satisfies Parameters<ExecutionRunHostBridge['start']>[0];
        let bridge = createBridge();
        const send = async (runId: string, message: string, answer: string) => {
          const started = await bridge.startTurnStream(runId, { message, userTranscript: { mode: 'suppress' } });
          if (!started.ok) throw new Error(`Could not start Voice turn: ${JSON.stringify(started)}`);
          let cursor = 0;
          const events: unknown[] = [];
          for (;;) {
            const result = await bridge.readTurnStream(runId, { streamId: started.streamId, cursor, waitForEvents: true });
            if (!result.ok) throw new Error(`Could not read Voice turn: ${JSON.stringify(result)}`);
            events.push(...result.events);
            if (result.done) {
              expect(events).toContainEqual(expect.objectContaining({ t: 'voice_output',
                output: expect.objectContaining({ kind: 'turn_final', text: answer }) }));
              return;
            }
            cursor = result.nextCursor;
          }
        };
        try {
          const first = await bridge.start(start);
          await send(first.runId, 'First Voice question', 'Voice reply 1.');
          await bridge.stop(first.runId);
          await bridge.waitForTerminal(first.runId);
          await bridge.dispose();
          bridge = createBridge();
          await expect(bridge.getForRequest(first.runId, sessionId, undefined, { refreshRetained: true })).resolves
            .toMatchObject({ launch: { connectedServicesSelection: connectedServices, modelSelection: { modelId } } });
          // Direct streaming has no provider Session to resume. Voice reopens with a fresh Run.
          await expect(bridge.ensure(first.runId, { resume: true })).resolves.toMatchObject({
            ok: false, errorCode: 'execution_run_not_allowed', resumeFailureKind: 'permanent',
          });
          const fresh = await bridge.start(start);
          expect(fresh.runId).not.toBe(first.runId);
          await send(fresh.runId, 'New Voice question after reopening', 'Voice reply 2.');
          expect(turns).toEqual([
            { payer, input: expect.arrayContaining([expect.objectContaining({ role: 'user', content: expect.stringContaining('First Voice question') })]) },
            { payer, input: expect.arrayContaining([expect.objectContaining({ role: 'user', content: expect.stringContaining('New Voice question after reopening') })]) },
          ]);
        } finally { await bridge.dispose(); }
      } finally {
        try { await providerResources.retire(); }
        finally { await fixture.cleanup(); }
      }
    } finally {
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
    }
  });
});
