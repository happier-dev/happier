import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManagedListOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { finishOwnCreationSetup } from './managedCreationSetup';

const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.sig`;
const homeCreated = { homeId: 'srv_home', presetId: 'cloud-preset' };

/** Claims one Run on an enrolled computer; Home's HTTP is the boundary. Returns what the Run did and how often it read the computer. */
async function runClaim(options: Readonly<{ presetTarget?: Readonly<{ homeId: string; presetId: string; controllerMachineId?: string }>;
  controllerId?: string; baked?: boolean; setupState?: 'skipped' | 'succeeded' }>) {
  let managedReads = 0;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = new URL(String(url)).pathname;
    if (path !== managedMachineActionEndpointPathV1('machines.managed.list')) throw new Error(`Unexpected Home request: ${path}`);
    managedReads += 1;
    expect(body).toEqual({ homeId: 'srv_home', enrolledMachineId: 'guest' });
    const launch = { provider: { pluginId: 'example.cloud', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {} };
    return { status: 200, data: ManagedListOutputV1Schema.parse({ machines: [{ presetContent: { recipientEnvelope: null,
      content: { t: 'plain', v: { v: 1, name: 'Cloud', launch,
        nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { vmId: 'vm-1' } } },
        setup: { scripts: [{ body: 'install-tools', affects: 'none' }] },
        ...(options.baked ? { preparationExecution: { launch, binaryPath: '/opt/happier' } } : {}) } } }, machine: {
      id: 'managed-1', homeId: 'srv_home', custodianAccountId: 'alice',
      preset: { id: 'cloud-preset', revision: 1, contentEncryptionMode: 'plain' },
      ...(options.controllerId ? { controller: { machineId: options.controllerId, installationId: 'controller-installation' } } : {}),
      allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
      enrolledMachineId: 'guest', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      ...(options.setupState ? { machineSetup: { state: options.setupState } } : {}),
    } }] }) };
  });
  const events: string[] = [];
  await executeClaimedRun({ machineId: 'guest', heartbeatMs: 60_000, leaseDurationMs: 120_000,
    claimed: { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Nightly', enabled: true },
      run: { id: 'cloud-run', automationId: 'automation-1', attempt: 1, revision: 1, recipeKind: 'workflow-v2',
        leaseExpiresAt: Date.now() + 120_000, triggerId: null, cause: { kind: 'manual', invokedAt: 100 },
        resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({ v: 2, templateVersion: 1,
          workflow: { t: 'plain', v: { workspace: { directory: '/workspace/project' }, executionTarget: { kind: 'session' },
            inlineDefinition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent',
              identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: [{ kind: 'step', id: 'work',
              document: { text: 'Do the work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } } },
          ...(options.presetTarget ? { presetTarget: options.presetTarget } : {}), triggerEvidence: null }) } },
    claimClient: { heartbeatRun: vi.fn(), failRun: async failure => { events.push(`failed ${failure.errorCode}`); } },
    resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }),
    // Reaching the coordinator is the Run starting its own work: the next step opens a Session.
    coordinateWorkflowRun: async () => { events.push('work'); return { state: 'succeeded' }; },
    finishOwnCreationSetup: (requestId, signal) => finishOwnCreationSetup({ homeId: 'srv_home', machineId: 'guest', requestId, signal,
      credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.invalid', isCurrent: async () => true,
      observeOperation: async () => { throw new Error('No setup was started'); } })
      // The executor leaves an unexpected failure to lease recovery; name it here instead of an empty event list.
      .catch((error: unknown) => { events.push(`threw ${String(error)}`); throw error; }) });
  return { events, managedReads };
}

/** Running, failing, restarting and refusing are proven against the real Home in ownCreationSetup.composed.integration.spec.ts. */
describe('a computer that owes no setup of its own', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    { name: 'its controller sets it up', options: { presetTarget: homeCreated, controllerId: 'laptop' }, reads: 1 },
    { name: 'its prepared image has nothing left to do', options: { presetTarget: homeCreated, baked: true }, reads: 1 },
    { name: 'the person continued without setup', options: { presetTarget: homeCreated, setupState: 'skipped' as const }, reads: 1 },
    { name: 'the Run names a controller', options: { presetTarget: { ...homeCreated, controllerMachineId: 'laptop' } }, reads: 0 },
    { name: 'it is an ordinary computer', options: {}, reads: 0 },
  ])('starts work directly when $name', async ({ options, reads }) => {
    expect(await runClaim(options)).toEqual({ events: ['work'], managedReads: reads });
  });
});
