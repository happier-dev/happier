import { describe, expect, it } from 'vitest';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import type { Machine } from '@/api/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { createLocalServicesDaemonFeatureGate } from '@/daemon/local/services/featureGate';
import { createLocalServicesDaemonRuntimeActionExecutor } from '@/daemon/local/services/actions/runtimeActionExecutor';

import { ApiMachineClient } from './apiMachine';

function createMachine(): Machine {
  return {
    id: 'machine-test',
    encryptionKey: new Uint8Array(32).fill(7),
    encryptionVariant: 'legacy',
    metadata: null,
    metadataVersion: 0,
    daemonState: null,
    daemonStateVersion: 0,
  };
}

describe('ApiMachineClient local service routes', () => {
  it('attaches real local service reads and policy-admitted controls to the machine RPC handler manager', async () => {
    const client = new ApiMachineClient('token', createMachine());
    const rpc = (client as unknown as {
      rpcHandlerManager: Pick<RpcHandlerManager, 'invokeLocal'>;
    }).rpcHandlerManager;
    const machineId = createMachine().id;
    const resolveServerFeaturesSnapshot = () => ({ status: 'ready' as const,
      features: FeaturesResponseSchema.parse({ features: {
        localServices: { enabled: true, inventory: { enabled: true }, launcher: { enabled: true }, actions: { enabled: true } },
        browser: { enabled: true, viewTargets: { enabled: true } },
      }, capabilities: {} }),
    });
    const runtime = createLocalServicesDaemonRuntime({ machineId, startLoop: false, processEnv: {}, now: () => 1_000,
      resolveServerFeaturesSnapshot,
      // OS inventory and accepted Account rows are external boundaries; domain routes stay real.
      scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
      workspaceFacts: () => ({ facts: [], acceptedWorkspaceRefs: [], diagnostics: [] }),
    });
    const gate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot });
    await gate.refresh();
    try {
      client.registerLocalServicesRoutes({ machineId, localServicesInventory: runtime.inventoryRoutes,
        localServicesLauncher: runtime.launcherRoutes, localServicesActions: runtime.actionRoutes,
        resolveLauncherActionExecutor: ({ ingress }) => {
          const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            readActionsSettings: () => normalizeActionsSettingsV1(null),
            approvalsCreate: async () => { throw new Error('Nobody may be asked about a service without a review'); },
            approvalsUpdate: async () => ({ ok: true }),
            approvalsWaitForDecision: async () => { throw new Error('Nobody was asked'); },
            runtimeActionExecute: createLocalServicesDaemonRuntimeActionExecutor({ featureGate: gate, ingress,
              routes: { launcherRoutes: runtime.launcherRoutes, actionRoutes: runtime.actionRoutes } }),
          });
          return { execute: (actionId, input, context) => executor.execute(actionId, input, { serverId: 'home-a', ...context }) };
        },
      });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, { machineId }))
        .resolves.toMatchObject({ protocolVersion: 1, snapshot: { machineId, entries: [] } });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, { machineId }))
        .resolves.toMatchObject({ protocolVersion: 1, snapshot: { machineId, targets: [] } });
      // The Machine's ingress has admitted this request; the Action policy behind it still asks.
      const invocation = { rpcContext: {}, admissionResult: { ok: true as const }, localActionContext: { surface: 'agent' as const, authority: 'account_automation' as const,
        actionRequestId: 'service-policy-request' } };
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START,
        { machineId, targetId: 'unavailable-declaration' }, invocation))
        // A service that can't be shown for review is neither asked about nor started.
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      await expect(rpc.invokeLocal(RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_COPY_URL, {
        requestId: 'request_1', target: { kind: 'inventory_entry', inventoryEntryId: 'entry_1', machineId },
        action: 'copy_url', force: false,
      }, invocation)).resolves.toMatchObject({
        requestId: 'request_1', status: 'denied', reasonCode: 'unknown_inventory_entry' });
      expect((await runtime.launcherRoutes.getSnapshot()).targets).toEqual([]);
    } finally { await runtime.stop(); }
  });
});
