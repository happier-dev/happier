import { savesDeploymentChange } from '../deploymentAccountChanges.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { MachineServiceAdoptInputV1Schema, MachineServiceAdoptResultV1Schema } from '../../../local/services/adoptionV1.js';
export * from '../../../local/services/adoptionV1.js';
import type { PreNormalizedActionSpec } from '../../actionSpecs.js';
import { RPC_METHODS } from '../../../rpc/methods.js';
import { isActionOutcomeUnknownErrorCodeV1 } from '../../actionExecutionResult.js';
import { actionInputServerId } from '../definition.js';
import { declareDeploymentPreparationScopeV1 } from '../deploymentPreparationScope.js';
import { MACHINE_SERVICE_ADOPT_ACTION_ID } from '../../../local/services/actionIdsV1.js';
import { readCommittedServiceAdoptionContinuationV1 } from '../../operations/v1.js';

function createMachineServiceAdoptionActionSpecs() {
  return [{
  id: MACHINE_SERVICE_ADOPT_ACTION_ID, title: 'Adopt a Compose project',
  deploymentPreparationScope: declareDeploymentPreparationScopeV1('adopt'),
  description: 'Review a watched Compose project and create its Environment without changing the running project.',
  safety: 'danger', sideEffectClass: 'write', changesAccount: savesDeploymentChange, approval: { result: 'required' }, approvalScope: 'machine',
  approvalPolicy: { uiConfirmation: 'direct' }, executionPlacement: 'machine', placements: [],
  originalExecution: { terminalRoot: 'host', daemonIngressSurfaces: ['cli', 'ui'] },
  requesterAccountContentDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine',
  operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
  sessionAllowedOutcome(result) {
    const output = MachineServiceAdoptResultV1Schema.safeParse(result.ok ? result.result : result.details).data;
    if (output?.kind === 'adopted') return output.changed === false ? undefined : 'done';
    if (output?.kind !== 'partial') return;
    if (output.environmentId) return 'partly';
    return isActionOutcomeUnknownErrorCodeV1(output.errorCode) ? 'unknown' : undefined;
  },
  operationReentry: snapshot => readCommittedServiceAdoptionContinuationV1(snapshot)
    || (snapshot.state === 'running' && MachineServiceAdoptResultV1Schema.safeParse(snapshot.result).data?.kind === 'partial')
    ? 'reinvoke'
    : snapshot.state === 'failed' && snapshot.error?.effectAttempted === false ? 'freshEquivalentInput' : 'replay',
  toolExposure: { agent: 'discoverable_only' },
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: true, voice: false },
  bindings: { rpcMethod: RPC_METHODS.MACHINES_SERVICE_ADOPT, mcpToolName: 'machines_services_adopt' },
  inputSchema: lazyZodSchema(() => MachineServiceAdoptInputV1Schema), outputSchema: lazyZodSchema(() => MachineServiceAdoptResultV1Schema),
  invocationServerIdForInput: actionInputServerId(MachineServiceAdoptInputV1Schema, input => input.serverId),
  cli: { acceptsServerId: true, commands: [{ path: ['machines', 'services', 'adopt'], visibility: 'canonical' }] },
  inputHints: { description: 'Review a watched Compose project and create its Environment without changing the running project.', fields: [
    { path: 'serverId', title: 'Home ID', widget: 'text', required: true },
    { path: 'machineId', title: 'Machine ID', widget: 'text', required: true },
    { path: 'serviceId', title: 'Watched service', widget: 'text', required: true },
    { path: 'mode', title: 'Review or apply', widget: 'text', required: true },
    { path: 'profiles', title: 'Profiles to use from now on', widget: 'json', required: true },
  ] },
}] as const satisfies readonly PreNormalizedActionSpec[];
}

export const MACHINE_SERVICE_ADOPTION_ACTION_SPECS: ReturnType<typeof createMachineServiceAdoptionActionSpecs> = lazyActionSpecArray(createMachineServiceAdoptionActionSpecs);
