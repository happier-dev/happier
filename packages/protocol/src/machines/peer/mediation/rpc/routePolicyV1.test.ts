import { describe, expect, it } from 'vitest';
import { AGENT_SIGN_IN_PREPARE_RPC_METHOD } from '../../../../daemon/agentSignIn.js';

import beforeEffectiveAccess from './fixtures/routePolicyV1.effective-access-before.json';

import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema } from '../../../../actions/externalActionApi.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../../../auth/apiTokenGrant.js';
import {
  RPC_METHODS,
  SESSION_RPC_METHODS,
  resolveEphemeralRunnerMachineRpcAuthority as resolveEphemeralRunnerMachineRpcAuthorityFromRpcSubpath,
} from '../../../../rpc/index.js';
import { PeerFlowKindV1Schema } from '../flowKind.js';
import { resolveMachineRpcGovernance } from './governanceV1.js';
import { getActionSpec, isReadOnlyMachineRpcMethod, listActionSpecRpcRegistrations } from '../../../../actions/actionSpecs.js';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '../../../../actions/operations/v1.js';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD } from '../../../../connect/connectedServicePoolSelection.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '../../../../connect/connectedAccountDaemonRpcV1.js';
import { resolveSocketRpcSessionAuthorization } from '../../../../rpc/socket.js';
import { ACTION_IDS, REVIEW_IMPORT_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1, isWorkspaceSyncRelationshipWriteActionId } from '../../../../actions/actionIds.js';
import { MACHINE_CAPABILITIES_DETECT_ACTION_ID } from '../../../../actions/specs/machineConnectionActionIdsV1.js';

async function importRpcPolicy() {
  return await import('./index').catch((error: unknown) => ({ importError: error }));
}

describe('MachineRpcRoutePolicyV1', () => {
  it.each([
    ['workspace.sync.relationships.list', RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST],
    ['workspace.sync.conflicts.list', RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST],
  ])('binds the signed %s read to its selected controller and method', async (actionId, method, otherMethod) => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const target = { machineId: 'controller', installationId: 'installed-controller' };
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'sync-read', binding: {
      accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', ...target, actionId, requestId: 'read-sync', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: target.machineId },
    } }).binding;
    expect(resolve(method, binding, target)).toBe(actionId);
    expect(resolve(otherMethod, binding, target)).toBeNull();
    expect(resolve(method, binding, { ...target, installationId: 'replacement' })).toBeNull();
    expect(resolve(method)).toBeNull();
  });

  it('lets an admitted MCP Test spend only its own native probe at the selected installation', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const target = { machineId: 'selected-machine', installationId: 'selected-installation' };
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'mcp-test-root', binding: {
      accountId: 'requester', custodianAccountId: 'installer', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', ...target, actionId: 'mcp.servers.test',
      requestId: 'approved-mcp-test', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: target.machineId },
    } }).binding;
    const method = RPC_METHODS.DAEMON_MCP_SERVERS_TEST;
    expect(resolve(method, binding, target)).toBe(binding.actionId);
    expect(resolve(method, binding)).toBe(binding.actionId);
    expect(resolve(method, binding, { ...target, installationId: 'replacement' })).toBeNull();
    expect(resolve(method, binding, { ...target, machineId: 'elsewhere' })).toBeNull();
    expect(resolve(method, { ...binding, target: { kind: 'session', sessionId: 'other' } }, target)).toBeNull();
    expect(resolve(method, { ...binding, actionId: 'mcp.servers.read' }, target)).toBeNull();
    expect(resolve(method)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_MCP_SERVERS_DETECT, binding, target)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, binding, target)).toBeNull();
  });
  it('retains the connected account Revoke root only on the owned control carrier', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'revoke-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'connectedServices.accounts.revoke', requestId: 'revoke', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
      sessionActionSource: { machineId: 'machine', installationId: 'installation' },
      sessionActionOrigin: { v: 1, requestId: 'revoke', caller: { kind: 'session', sessionId: 'session', starterDepth: 1, turnDepth: 2 },
        sourceTurnId: 'turn', callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    } }).binding;
    const method = CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD;
    const target = { machineId: 'machine', installationId: 'installation' };
    expect(resolve(method, { ...binding, accountId: 'foreign' }, target)).toBeNull();
    expect(resolve(method, binding, { ...target, machineId: 'another-machine' })).toBeNull();
    expect(resolve(method, binding, { ...target, installationId: 'another-installation' })).toBeNull();
    expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'another-machine' } }, target)).toBeNull();
    expect(resolve(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, binding, target)).toBeNull();
    expect(resolve(method, { ...binding, actionId: 'connectedServices.catalog.list' }, target)).toBe('connectedServices.catalog.list');
    expect(resolve(method, binding, target)).toBe(binding.actionId);
  });
  it('keeps Provider preparation and verification under their exact admitted root and installation', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'provider-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'providers.connections.endpoint.set', requestId: 'set-endpoint', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    const describe = RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE;
    // Control: an existing direct command spends its original signed root.
    expect(resolve(RPC_METHODS.BASH, { ...binding, actionId: 'machines.command.run' })).toBe('machines.command.run');
    expect(resolve(describe, { ...binding, actionId: 'machines.command.run' })).not.toBe('machines.command.run');
    expect(resolve(describe, binding)).toBe(binding.actionId);
    // The question about a detected Provider reads its name and address on the same computer.
    const detected = { ...binding, actionId: 'providers.connections.enable_detected' };
    expect(resolve(describe, detected)).toBe(detected.actionId);
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_PROBE, detected)).toBeNull();
    expect(resolve(describe, detected, { machineId: 'machine', installationId: 'other' })).toBeNull();
    expect(resolve(describe, { ...binding, actionId: 'providers.connections.enabled.set' })).toBeNull();
    // Standalone reads keep their own purpose.
    expect(resolve(describe, { ...binding, actionId: 'providers.connections.describe' })).toBe('providers.connections.describe');
    const foreign = { ...binding, accountId: 'requester' };
    expect(resolve(describe, { ...foreign, actionId: 'providers.connections.describe' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE,
      { ...foreign, actionId: 'providers.connections.enabled.set' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_MODELS,
      { ...foreign, actionId: 'providers.models.list' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_PROBE,
      { ...foreign, actionId: 'providers.probe' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS,
      { ...foreign, actionId: 'providers.binding.status' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE, binding)).toBe(binding.actionId);
    expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_PROBE, binding)).toBeNull();
    expect(resolve(describe, binding, { machineId: 'machine', installationId: 'other' })).toBeNull();
    expect(resolve(describe, binding, { machineId: 'other', installationId: 'installation' })).toBeNull();
    expect(resolve(describe, { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
    for (const actionId of ['providers.connections.create_custom', 'providers.connections.create_contribution'] as const) {
      const created = { ...binding, actionId };
      expect(resolve(describe, created)).toBe(actionId);
      expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_PROBE, created)).toBe(actionId);
      expect(resolve(RPC_METHODS.DAEMON_PROVIDERS_MODELS, created)).not.toBe(actionId);
    }
  });
  it('retains each native sign-in root on only its declared terminal phases', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'sign-in-root', binding: {
      accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'machines.agents.signIn.start', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolveMachineRpcRoutePolicy(AGENT_SIGN_IN_PREPARE_RPC_METHOD).sharedMachineAccess).toBe('use');
    for (const method of [AGENT_SIGN_IN_PREPARE_RPC_METHOD, RPC_METHODS.DAEMON_TERMINAL_ENSURE, RPC_METHODS.DAEMON_TERMINAL_CLOSE]) {
      expect(resolve(method, binding)).toBe(binding.actionId);
      expect(resolve(method, binding, { machineId: 'machine', installationId: 'other' })).not.toBe(binding.actionId);
    }
    const cancel = { ...binding, actionId: 'machines.agents.signIn.cancel' };
    expect(resolve(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, binding)).toBeNull();
    expect(resolve(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, { ...binding, accountId: binding.custodianAccountId }))
      .toBe(binding.actionId);
    expect(resolve(CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, binding)).toBeNull();
    expect(resolve(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, cancel)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_TERMINAL_LIST, cancel)).toBe(cancel.actionId);
    expect(resolve(RPC_METHODS.DAEMON_TERMINAL_CLOSE, cancel)).toBe(cancel.actionId);
    expect(resolve(RPC_METHODS.DAEMON_TERMINAL_ENSURE, cancel)).not.toBe(cancel.actionId);
    expect(resolve(RPC_METHODS.DAEMON_TERMINAL_INPUT, binding)).not.toBe(binding.actionId);
    const restart = { ...binding, actionId: 'machines.agents.signIn.restart' };
    expect(resolve(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, restart)).toBeNull();
    for (const method of [AGENT_SIGN_IN_PREPARE_RPC_METHOD, RPC_METHODS.DAEMON_TERMINAL_LIST,
      RPC_METHODS.DAEMON_TERMINAL_CLOSE, RPC_METHODS.DAEMON_TERMINAL_ENSURE]) {
      expect(resolve(method, restart)).toBe(restart.actionId);
    }
    expect(resolve(AGENT_SIGN_IN_PREPARE_RPC_METHOD, { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
  });

  it('limits a protected setup decision to its repository inspection RPC', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const { PROJECT_DEFINITION_ACTION_RPC_METHODS_V1: methods } = await import('../../../../actions/projectDefinitionActionIdsV1.js');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'setup-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: 'projects.setup.set',
      requestId: 'accept', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolve(methods['projects.inspect'], binding)).toBe('projects.inspect');
    expect(resolve(methods['projects.manifest.update'], binding)).toBeNull();
  });
  it.each(['execution.run.start', 'execution.run.ensure', 'execution.run.ensure_or_start',
    'execution.run.send', 'execution.run.action', 'execution.run.stream.start', 'execution.run.stream.cancel', 'execution.run.cancel_turn', 'execution.run.stop',
    'workflow.run.start',
    'subagents.delegate.start', 'subagents.plan.start', 'voice_agent.start', REVIEW_START_ACTION_ID_V1, REVIEW_IMPORT_ACTION_ID_V1] as const)(
    'retains %s only for passive preflight on its installed Machine', async actionId => {
      const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
      const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'run-root', binding: {
        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId,
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } }).binding;
      expect(resolve(RPC_METHODS.CAPABILITIES_DESCRIBE, binding,
        { machineId: 'machine', installationId: 'installation' })).toBe(actionId);
      expect(resolve(RPC_METHODS.CAPABILITIES_DESCRIBE)).toBeNull();
      expect(resolve(RPC_METHODS.CAPABILITIES_DESCRIBE, binding,
        { machineId: 'other', installationId: 'installation' })).toBeNull();
      expect(resolve(RPC_METHODS.CAPABILITIES_DESCRIBE, binding,
        { machineId: 'machine', installationId: 'other' })).toBeNull();
      expect(resolve(RPC_METHODS.CAPABILITIES_DETECT, binding)).not.toBe(actionId);
    });
  it.each(['execution.run.get', 'execution.run.list', 'execution.run.wait', 'execution.run.permission.respond'])(
    'gives %s, which neither starts nor steers a Run, no preflight', async actionId => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'run-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId,
      requestId: 'read', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolve(RPC_METHODS.CAPABILITIES_DESCRIBE, binding, { machineId: 'machine', installationId: 'installation' })).not.toBe(actionId);
  });
  it('retains the exact model-list requester on selected-account catalog discovery', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'models-root', binding: {
      accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'agents.models.list', requestId: 'models', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    const method = RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION;
    expect(resolve(method, binding)).toBe('agents.models.list');
    expect(resolve(method)).toBeNull();
    expect(resolve(method, { ...binding, actionId: 'agents.config_options.list' })).toBeNull();
    expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
    expect(resolve(method, binding, { machineId: 'machine', installationId: 'other' })).toBeNull();
  });
  it('derives the inventory Action a native capability probe answers from its signed root', async () => {
    const { resolveCapabilityInvocationExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'models-root', binding: {
      accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'agents.models.list', requestId: 'models', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolve('probeModels', binding)).toBe('agents.models.list');
    expect(resolve('probeModes', { ...binding, actionId: 'agents.session_modes.list' })).toBe('agents.session_modes.list');
    expect(resolve('probeConfigOptions', { ...binding, actionId: 'agents.config_options.list' })).toBe('agents.config_options.list');
    expect(resolve('probeConfigOptions', binding)).toBeNull();
    expect(resolve('install', binding)).toBeNull();
    expect(resolve('probeModels')).toBeNull();
    expect(resolve('probeModels', { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
  });
  it('spends only the exact fresh-spawn root on its private directory preflight', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'spawn-root', binding: {
      accountId: 'member', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'session.spawn_new', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    const method = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
    expect(resolve(method, binding)).toBe('session.spawn_new');
    expect(resolve(method)).toBeNull();
    expect(resolve(method, { ...binding, actionId: 'session.open' })).toBeNull();
    expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
    expect(resolve(method, binding, { machineId: 'machine', installationId: 'other' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, binding)).toBeNull();
    expect(resolve(RPC_METHODS.SPAWN_HAPPY_SESSION, binding)).toBeNull();
  });
  it('keeps a contributed Session start’s directory and Agent reads on its admitted installation', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const target = { machineId: 'machine', installationId: 'installation' };
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'plugin-root', binding: {
      ...target, accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', actionId: 'action.invoke', contributedActionId: 'test.plugin/actions/session-start',
      requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: target.machineId },
    } }).binding;
    const child = { actionId: 'session.spawn_new', role: 'actions.execute', inputDigest: 'a'.repeat(43) };
    const method = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
    expect(resolve(method, binding, target, child)).toBe('session.spawn_new');
    expect(resolve(method, binding, target)).toBeNull();
    expect(resolve(method, { ...binding, contributedActionId: undefined }, target, child)).toBeNull();
    expect(resolve(method, binding, target, { ...child, role: 'deployment.prepare' })).toBeNull();
    expect(resolve(method, binding, target, { ...child, actionId: 'session.message.send' })).toBeNull();
    expect(resolve(method, binding, { ...target, machineId: 'other' }, child)).toBeNull();
    expect(resolve(method, binding, { ...target, installationId: 'replacement' }, child)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, binding, target, child)).toBeNull();
    expect(resolve(RPC_METHODS.SPAWN_HAPPY_SESSION, binding, target, child)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, binding, target, child)).toBeNull();
    const inventory = { ...child, actionId: 'machines.agents.list', role: 'session_agent_inventory' };
    expect(resolve(RPC_METHODS.CAPABILITIES_DETECT, binding, target, inventory)).toBe('machines.agents.list');
    expect(resolve(RPC_METHODS.CAPABILITIES_DETECT, binding, target, child)).not.toBe(inventory.actionId);
    expect(resolve(RPC_METHODS.CAPABILITIES_DETECT, binding, target, { ...inventory, role: child.role })).not.toBe(inventory.actionId);
    expect(resolve(RPC_METHODS.CAPABILITIES_DETECT, binding, { ...target, installationId: 'replacement' }, inventory)).not.toBe(inventory.actionId);
    expect(resolve(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, binding, target,
      { ...child, actionId: 'machines.agents.install', role: 'session_agent_acquire' })).toBeNull();
  });
  it('spends the admitted capability-refresh Action on its native detection effect', async () => {
    const { resolveMachineRpcExternalActionEffectV1, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'refresh-root', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: MACHINE_CAPABILITIES_DETECT_ACTION_ID, requestId: 'refresh', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.CAPABILITIES_DETECT, binding)).toBe(binding.actionId);
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.CAPABILITIES_DETECT)).toMatchObject({
      actionSpecId: MACHINE_CAPABILITIES_DETECT_ACTION_ID, rpcClassification: 'action_spec_bound',
      sharedMachineAccess: 'use', requesterExecutionIsolationRequired: true,
    });
    expect(getActionSpec(MACHINE_CAPABILITIES_DETECT_ACTION_ID).sideEffectClass).toBe('read');
    expect(isReadOnlyMachineRpcMethod(RPC_METHODS.CAPABILITIES_DETECT)).toBe(true);
  });
  it('requires the custodian Account and a native Session origin for Copy readiness detection', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } = await import('../../../../bots/templates/botTemplateActionIdsV1.js');
    const target = { machineId: 'machine', installationId: 'installation' };
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'copy-root', binding: {
      ...target, accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', actionId: BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, requestId: 'copy',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: target.machineId },
      sessionActionSource: target,
      sessionActionOrigin: { v: 1, requestId: 'copy', caller: { kind: 'session', sessionId: 'session', starterDepth: 1, turnDepth: 2 },
        sourceTurnId: 'turn', callerPermissionMode: 'default',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    } }).binding;
    const method = RPC_METHODS.CAPABILITIES_DETECT;
    expect(resolve(method, binding, target)).toBe(BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1);
    expect(resolve(method, { ...binding, accountId: 'team-member' }, target)).toBeNull();
    // Home refuses this effect under a Copy root because it requires a separate Action.
    expect(resolve(method, { ...binding, sessionActionOrigin: undefined }, target)).toBe(MACHINE_CAPABILITIES_DETECT_ACTION_ID);
  });
  it('requires Home-bound Action admission for a Session workspace shell', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_WORKSPACE_FILES_EXEC)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'workspace.files.exec',
      requesterExecutionIsolationRequired: true,
    });
  });
  it('keeps held Agent terminal attachment on the authenticated Session-owner route', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    for (const method of [SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_OPEN,
      SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_READ, SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_INPUT,
      SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_DETACH]) {
      expect(resolveSocketRpcSessionAuthorization(method)).toMatchObject({ authority: 'sessionOwner', routeToSessionOwnerDaemon: true });
      const policy = resolveMachineRpcRoutePolicy(method);
      expect(policy).toMatchObject({ routeClass: 'server_required', serverRequiredReason: 'auth',
        sharedMachineAccess: 'custodian_only', scope: { accountRequired: true, machineRequired: true, serverRequired: true } });
      expect(policy.ephemeralRunnerAuthority).toBeUndefined();
    }
  });

  it('keeps Cloud transcript observation on the authenticated Session owner route', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    const method = SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1;
    expect(resolveSocketRpcSessionAuthorization(method)).toMatchObject({
      authority: 'sessionOwner', routeToSessionOwnerDaemon: true,
    });
    expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'durable_session_write', rpcClassification: 'internal_only',
    });
  });

  it('keeps scheduled Project files copy on the authenticated Home route for the source custodian', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_WORKFLOW_PROJECT_FILES_COPY)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'auth',
      rpcClassification: 'internal_only',
      sharedMachineAccess: 'custodian_only',
    });
  });

  it('preserves declared methods and effective access through declaration consolidation', async () => {
    const { MACHINE_RPC_ROUTE_POLICIES, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    // Captured from the public table before removing access overlays, including
    // duplicate rows and their order; independent of the rewritten declarations.
    // Includes later reviewed declarations: install Use, managed rollout/resize,
    // Project definitions, legacy Sync Manage, private managed-service custody, and native reset credits.
    expect(MACHINE_RPC_ROUTE_POLICIES.map(({ method, sharedMachineAccess }) => [method, sharedMachineAccess]))
      .toEqual(beforeEffectiveAccess);
    expect(resolveMachineRpcRoutePolicy('unknown.method')).toMatchObject({
      routeClass: 'server_required', sharedMachineAccess: 'custodian_only', serverRequiredReason: 'unclassified',
    });
  });

  it.each([
    CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
    CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
  ])(
    'explicitly classifies custodian Account connected-account access for %s', async method => {
      const { MACHINE_RPC_ROUTE_POLICIES, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
      expect(MACHINE_RPC_ROUTE_POLICIES.some(policy => policy.method === method)).toBe(true);
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', sharedMachineAccess: 'custodian_only', serverRequiredReason: 'auth',
      });
    },
  );
  it('keeps isolation Preview and Set as distinct signed effects', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'set-proof', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'guest', installationId: 'guest-installation',
      actionId: 'machines.agentIsolation.set', requestId: 'first-set', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'guest' },
    } }).binding;
    expect(resolve('machines.agentIsolation.preview', binding)).toBe('machines.agentIsolation.preview');
    expect(resolve('machines.agentIsolation.preview')).toBe('machines.agentIsolation.preview');
    expect(resolve('machines.agentIsolation.set', { ...binding, actionId: 'machines.agentIsolation.preview' }))
      .toBe('machines.agentIsolation.set'); // Caller still must match the returned effect to its signed binding.
  });
  it('admits Workflow Start only through its server-required requester execution policy', async () => {
    const { resolveMachineRpcRoutePolicy: resolve } = await import('./routePolicyV1');
    expect(resolve('workflow.run.start')).toMatchObject({ routeClass: 'server_required',
      serverRequiredReason: 'auth', sharedMachineAccess: 'use', rpcClassification: 'action_spec_bound',
      actionSpecId: 'workflow.run.start', requesterExecutionIsolationRequired: true,
      scope: { accountRequired: true, machineRequired: true, serverRequired: true } });
    for (const method of ['not.registered', RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE]) {
      expect(resolve(method)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    }
  });

  it('admits requester-owned Sync controls while preserving isolation and separate raw target custody', async () => {
    const { resolveMachineRpcRoutePolicy: resolve } = await import('./routePolicyV1');
    for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET, RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH, RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_PAUSE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RESUME,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TERMINATE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_FILE_READ]) {
      expect(resolve(method), method).toMatchObject({ sharedMachineAccess: 'use',
        requesterExecutionIsolationRequired: true, routeClass: 'server_required' });
    }
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_RECOVER)).toMatchObject({
      sharedMachineAccess: 'use', requesterExecutionIsolationRequired: true, routeClass: 'server_required',
    });
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT)).toMatchObject({
      sharedMachineAccess: 'manage', routeClass: 'server_required',
    });
    for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_STAGE,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_APPLY, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_STAGE_DISCARD,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE]) {
      expect(resolve(method).sharedMachineAccess).toBe('custodian_only');
    }
  });
  it('retains the exact Sync write Action root for create and observe without accepting another Action', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'sync-write-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'guest', installationId: 'guest-installation',
      actionId: 'workspace.sync.relationship.create', requestId: 'sync-create', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'guest' },
    } }).binding;
    for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE]) {
      for (const actionId of ACTION_IDS.filter(isWorkspaceSyncRelationshipWriteActionId)) {
        expect(resolve(method, { ...binding, actionId })).toBe(actionId);
      }
      expect(resolve(method, { ...binding, actionId: 'machines.terminal.open' })).toBeNull();
      expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'another-machine' } })).toBeNull();
      expect(resolve(method)).toBeNull();
    }
  });
  it('maps workspace.sync.conflict.resolve to DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE only for its exact target machine', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'sync-conflict-resolve-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'controller-machine', installationId: 'controller-installation',
      actionId: 'workspace.sync.conflict.resolve', requestId: 'sync-conflict-resolve', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'controller-machine' },
    } }).binding;
    const selected = { machineId: 'controller-machine', installationId: 'controller-installation' };
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, binding)).toBe('workspace.sync.conflict.resolve');
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, binding, selected)).toBe('workspace.sync.conflict.resolve');
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, { ...binding, actionId: 'workspace.sync.relationship.create' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, { ...binding, actionId: 'machines.terminal.open' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, { ...binding, target: { kind: 'machine', machineId: 'other-machine' } })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, binding, { ...selected, machineId: 'other-machine' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE, binding, { ...selected, installationId: 'other-installation' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE)).toBeNull();
  });
  it.each(['machines.agents.list', 'review.engines.list'])('spends the exact %s inventory root on both inventory observation phases', async actionId => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'inventory-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'guest', installationId: 'guest-installation',
      actionId, requestId: 'inventory', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'guest' },
    } }).binding;
    const selected = { machineId: 'guest', installationId: 'guest-installation' };
    for (const method of [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
      RPC_METHODS.CAPABILITIES_DETECT]) {
      expect(resolve(method, binding, selected)).toBe(actionId);
      expect(resolve(method, { ...binding, accountId: 'owner' }, selected)).toBe(actionId);
      // A native detection call has its own Action identity. The inventory
      // composite above retains its exact root; unrelated roots cannot match it.
      const nativeEffect = method === RPC_METHODS.CAPABILITIES_DETECT ? MACHINE_CAPABILITIES_DETECT_ACTION_ID : null;
      expect(resolve(method)).toBe(nativeEffect);
      expect(resolve(method, { ...binding, actionId: 'machines.agents.install' }, selected)).toBe(nativeEffect);
      expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'foreign' } }, selected)).toBeNull();
      expect(resolve(method, binding, { ...selected, machineId: 'foreign' })).toBeNull();
      expect(resolve(method, binding, { ...selected, installationId: 'replacement' })).toBeNull();
    }
    expect(resolve(RPC_METHODS.CAPABILITIES_INVOKE, binding, selected)).toBeNull();
  });
  it('admits personal desktop controls with Use while retaining Manage for the host desktop', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    expect(resolveMachineRpcRoutePolicy('daemon.computer.personal.actions.execute')).toMatchObject({
      sharedMachineAccess: 'use', requesterExecutionIsolationRequired: true, rpcClassification: 'internal_only',
    });
    expect(resolveMachineRpcRoutePolicy('daemon.machines.liveStream.source.admit')).toMatchObject({
      sharedMachineAccess: 'use', requesterExecutionIsolationRequired: true, rpcClassification: 'internal_only',
    });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START)).toMatchObject({
      sharedMachineAccess: 'use', requesterExecutionIsolationRequired: true, rpcClassification: 'internal_only',
    });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START)).toMatchObject({ sharedMachineAccess: 'manage' });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE)).toMatchObject({ sharedMachineAccess: 'manage' });
  });
  it('admits private native vault operations only with Machine Manage authority', async () => {
    const { resolveMachineRpcRoutePolicy, validateMachineRpcGrantAllowedMethods } = await import('./routePolicyV1');
    expect(validateMachineRpcGrantAllowedMethods([RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE])).toEqual({ ok: true });
    expect(resolveMachineRpcGovernance(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE)).toEqual({ rpcClassification: 'internal_only', agentMachineReach: 'drive' });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE)).toMatchObject({
      routeClass: 'direct_ephemeral', sharedMachineAccess: 'manage',
      scope: { accountRequired: true, machineRequired: true, serverRequired: false },
    });
  });
  it('routes revision file reads through the server under their SCM Action', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SCM_FILE_READ)).toMatchObject({
      method: RPC_METHODS.SCM_FILE_READ,
      routeClass: 'server_required',
      serverRequiredReason: 'ambiguous',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'scm.file.read',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(RPC_METHODS.SCM_FILE_READ)).toBeNull();
  });

  it('projects prepare-between only from Project worker Script, Compute, Service Start and Move roots', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'finite-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'worker', installationId: 'worker-installation',
      actionId: 'projects.script.run', requestId: 'run', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'worker' },
    } }).binding;
    for (const actionId of ['projects.script.run', 'projects.compute.exec', 'projects.service.relocate', 'localServices.launcher.start'] as const) {
      expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, { ...binding, actionId })).toBe(actionId);
    }
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, { ...binding, actionId: 'projects.open' })).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, { ...binding,
      target: { kind: 'machine', machineId: 'foreign' } })).toBeNull();
  });
  it('classifies Agent install job transports without promoting native mutations to direct routes', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    for (const method of [RPC_METHODS.DAEMON_AGENTS_INSTALL_START, RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL,
      RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST]) {
      // Only starting an install drives the Machine; cancel and reads are outside the Agent Machine limit.
      expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'internal_only',
        agentMachineReach: method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START ? 'drive' : 'outside' });
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
        rpcClassification: 'internal_only', scope: { accountRequired: true, machineRequired: true, serverRequired: true } });
    }
  });
  it('spends install status and cancellation only on their exact admitted Machine root', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-job', binding: {
      accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'machines.agents.install.status', requestId: 'status', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    for (const [method, actionId] of [
      [RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, 'machines.agents.install.status'],
      [RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL, 'machines.agents.install.cancel'],
    ] as const) {
      const root = { ...binding, actionId };
      expect(resolve(method, root)).toBe(actionId);
      expect(resolve(method)).toBeNull();
      expect(resolve(method, { ...root, actionId: 'machines.agents.install' })).toBeNull();
      expect(resolve(method, { ...root, target: { kind: 'machine', machineId: 'other-machine' } })).toBeNull();
      expect(resolve(method, root, { machineId: 'machine', installationId: 'replaced' })).toBeNull();
    }
  });
  it('spends only an exact Found root on the existing download transport', async () => {
    const { resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    for (const actionId of ['skills.found.read', 'skills.found.adopt'] as const) {
      const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-found', binding: {
        accountId: 'requester', authentication: { kind: 'terminal', tokenEpoch: 1 },
        serverIdentityId: `srv_${'a'.repeat(32)}`, machineId: 'native', installationId: 'native-installation',
        custodianAccountId: 'requester', actionId, requestId: 'found-request', requestEnvelopeDigest: 'b'.repeat(43),
        target: { kind: 'machine', machineId: 'native' },
      } }).binding;
      for (const method of [RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_INIT, RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK,
        RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_FINALIZE, RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_ABORT,
        RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE, RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
        RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
        RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT]) {
        expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBe(actionId);
        expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, target: { kind: 'session', sessionId: 'selected-session' } })).toBe(actionId);
        expect(resolveMachineRpcExternalActionEffectV1(method)).toBeNull();
        expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, actionId: 'skills.list' })).toBeNull();
        expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, target: { kind: 'machine', machineId: 'another' } })).toBeNull();
      }
      expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, binding)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.DAEMON_REGISTRIES_DOWNLOAD_INIT, binding)).toBeNull();
    }
  });
  it('projects rollback only from the rollback Action bound to a Session', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const actionId = SESSION_RPC_METHODS.SESSION_ROLLBACK;
    const scoped = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-rollback', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: `srv_${'a'.repeat(32)}`, machineId: 'native', installationId: 'native-installation',
      custodianAccountId: 'requester', actionId, requestId: 'rollback-request', requestEnvelopeDigest: 'b'.repeat(43),
      target: { kind: 'session', sessionId: 'exact-session' },
    } }).binding;
    expect(resolve(actionId, scoped)).toBe(actionId);
    expect(resolve(actionId, { ...scoped, target: { kind: 'machine', machineId: 'native' } })).toBeNull();
    expect(resolve(actionId, { ...scoped, actionId: 'session.open' })).toBeNull();
    expect(resolve(RPC_METHODS.SPAWN_HAPPY_SESSION, scoped)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, scoped)).toBeNull();
  });
  it('projects the signed model transition only from the model Action bound to a Session', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const method = SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION;
    const scoped = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-model', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: `srv_${'a'.repeat(32)}`, machineId: 'native', installationId: 'native-installation',
      custodianAccountId: 'custodian', actionId: 'session.model.set', requestId: 'model-request', requestEnvelopeDigest: 'b'.repeat(43),
      target: { kind: 'session', sessionId: 'exact-session' },
    } }).binding;
    expect(resolve(method, scoped)).toBe('session.model.set');
    expect(resolve(method, { ...scoped, target: { kind: 'machine', machineId: 'native' } })).toBeNull();
    // Each signed Session method spends only its own declared Action.
    expect(resolve(method, { ...scoped, actionId: SESSION_RPC_METHODS.SESSION_ROLLBACK })).toBeNull();
    expect(resolve(SESSION_RPC_METHODS.SESSION_ROLLBACK, scoped)).toBeNull();
  });
  it('spends only the matching filesystem transfer direction and exact Machine root', async () => {
    const { resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-transfer', binding: {
      accountId: 'requester', authentication: { kind: 'terminal', tokenEpoch: 1 },
      serverIdentityId: `srv_${'a'.repeat(32)}`, machineId: 'native', installationId: 'native-installation',
      custodianAccountId: 'requester', actionId: 'daemon.filesystem.download', requestId: 'download-request',
      requestEnvelopeDigest: 'b'.repeat(43), target: { kind: 'machine', machineId: 'native' },
    } }).binding;
    for (const method of [RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
      RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT]) {
      expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBe('daemon.filesystem.download');
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, actionId: 'daemon.filesystem.upload' })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, target: { kind: 'machine', machineId: 'other' } })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, target: { kind: 'session', sessionId: 'other-session' } })).toBeNull();
    }
    for (const method of [RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
      RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT]) {
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, actionId: 'daemon.filesystem.upload' })).toBe('daemon.filesystem.upload');
      expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBeNull();
    }
  });
  it('admits machine skill installation only through its canonical server-required Action routes', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    for (const actionId of ['skills.machine.install', 'skills.machine.uninstall'] as const) {
      const method = getActionSpec(actionId).bindings?.rpcMethod;
      expect(method).toBeDefined();
      if (!method) throw new Error('Machine skill Action requires its native route');
      expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId: actionId });
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
        serverRequiredReason: 'destructive_or_recovery_mutation', rpcClassification: 'action_spec_bound',
        actionSpecId: actionId, sharedMachineAccess: 'manage' });
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBe(actionId);
    }
  });
  it('projects each public machine terminal Action through its existing server-required native route', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    for (const actionId of ['machines.terminal.open', 'machines.terminal.list', 'machines.terminal.read',
      'machines.terminal.write', 'machines.terminal.close', 'machines.terminal.restart'] as const) {
      const method = getActionSpec(actionId).bindings?.rpcMethod;
      expect(method).toBeDefined();
      if (!method) throw new Error('Machine terminal Action requires its native route');
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
        rpcClassification: 'action_spec_bound', actionSpecId: actionId });
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBe(actionId);
    }
  });
  it('retains the transition root only for its named stop and activation effects', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'transition-root', binding: {
      accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: 'session.agent.transition',
      requestId: 'original', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    for (const method of [RPC_METHODS.STOP_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE]) {
      expect(resolve(method, binding)).toBe('session.agent.transition');
    }
    expect(resolve(RPC_METHODS.SESSION_SPAWN_NEW, binding)).not.toBe('session.agent.transition');
    expect(resolve(RPC_METHODS.STOP_SESSION)).not.toBe('session.agent.transition');
  });
  it('keeps physical Stop as the effect when Archive is the retained root', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'archive-root', binding: {
      accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId: 'session.archive',
      requestId: 'original', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    expect(resolve(RPC_METHODS.STOP_SESSION, binding)).toBe('session.stop');
  });
  it('admits versioned inactive goal wake only as its canonical Session Action', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    const method = RPC_METHODS.DAEMON_SESSION_GOAL_SET_V2;
    expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId: 'session.goal.set' });
    expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
      serverRequiredReason: 'durable_session_write' });
    expect(resolveMachineRpcExternalActionEffectV1(method)).toBe('session.goal.set');
  });
  it.each([
    [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, 'session.usageLimit.waitResume.enable'],
    [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, 'session.usageLimit.waitResume.cancel'],
    [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, 'session.usageLimit.checkNow'],
  ])('admits %s under a signed requester only as its own Usage Action', async (method, actionId) => {
    const { resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    expect(resolveMachineRpcExternalActionEffectV1(method)).toBe(actionId);
  });
  it.each([RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT])(
    'binds %s to the exact admitted native reset credit custodian', async method => {
      const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
      const actionId = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit;
      const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'native-reset-root', binding: {
        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home', machineId: 'machine', installationId: 'installation', actionId,
        requestId: 'original', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId: 'limited-session' },
      } }).binding;
      expect(resolve(method, binding, { machineId: 'machine', installationId: 'installation' })).toBe(actionId);
      expect(resolve(method, binding, { machineId: 'machine', installationId: 'retired' })).toBeNull();
      expect(resolve(method, { ...binding, accountId: 'guest' })).toBeNull();
      expect(resolve(method, { ...binding, actionId: SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow })).toBeNull();
      expect(resolve(method)).toBeNull();
    },
  );
  it('binds committed-copy review to the public read without granting shared Machine access or removal', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT;
    expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound',
      actionSpecId: 'projects.worker.copy.inspect' });
    expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
      sharedMachineAccess: 'custodian_only' });
    expect(resolveMachineRpcExternalActionEffectV1(method)).toBe('projects.worker.copy.inspect');
    expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE)).toBeNull();
  });
  it('restricts handoff preflight authority to its read-only checks and the TARGET workspace capture on its exact admitted peers', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-preflight', binding: {
      accountId: 'requester', principalId: 'requester', credentialId: '11111111-1111-4111-8111-111111111111',
      grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: `srv_${'a'.repeat(32)}`,
      machineId: 'target', installationId: 'target-installation', custodianAccountId: 'custodian',
      actionId: 'session.handoff', requestId: 'original-request', requestEnvelopeDigest: 'b'.repeat(43),
      target: { kind: 'machine', machineId: 'target' },
      handoffAdmission: { sessionId: 'moved-session', sourceMachineId: 'source', targetMachineId: 'target',
        sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
      handoffPreflight: { rootRequestId: 'original-request', rootRequestEnvelopeDigest: 'a'.repeat(43) },
    } }).binding;
    const check = RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3;
    const capability = RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET;
    // The workspace capture is the family's one effectful phase, admitted on the TARGET only.
    const capture = RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3;
    for (const method of [check, capability, capture]) {
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'server_required',
        rpcClassification: 'internal_only', sharedMachineAccess: 'use' });
      expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBe('session.handoff');
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, handoffPreflight: undefined })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, installationId: 'retired' })).toBeNull();
    }
    const source = { ...binding, machineId: 'source', installationId: 'source-installation',
      target: { kind: 'machine' as const, machineId: 'source' } };
    expect(resolveMachineRpcExternalActionEffectV1(capability, source)).toBe('session.handoff');
    expect(resolveMachineRpcExternalActionEffectV1(check, source)).toBeNull();
    expect(resolveMachineRpcExternalActionEffectV1(capture, source)).toBeNull();
    for (const method of [RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3,
      RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3,
      RPC_METHODS.SPAWN_HAPPY_SESSION]) {
      expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBeNull();
    }
  });
  it('binds Search settings and index control transports to their canonical Actions', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    for (const [method, actionSpecId] of [
      [RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET, 'search.settings.get'],
      [RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET, 'search.settings.set'],
      [RPC_METHODS.DAEMON_MEMORY_STATUS, 'memory.status'],
      [RPC_METHODS.DAEMON_MEMORY_CLEAR_INDEX, 'memory.clear_index'],
    ] as const) {
      expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId });
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBe(actionSpecId);
    }
    // Both show the owner's own index: Sessions, folders and documents.
    for (const method of [RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET, RPC_METHODS.DAEMON_MEMORY_STATUS]) {
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    }
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_MEMORY_CLEAR_INDEX)).toMatchObject({
      routeClass: 'server_required', sharedMachineAccess: 'manage', serverRequiredReason: 'destructive_or_recovery_mutation',
    });
  });
  it('binds the personal pool selection read to its Action without granting shared Machine Use', async () => {
    const { resolveMachineRpcRoutePolicy, resolveMachineRpcExternalActionEffectV1 } = await import('./routePolicyV1');
    expect(resolveMachineRpcGovernance(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD)).toMatchObject({
      rpcClassification: 'action_spec_bound', actionSpecId: 'connectedServices.pools.selection.get',
    });
    expect(resolveMachineRpcRoutePolicy(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth',
      rpcClassification: 'action_spec_bound', actionSpecId: 'connectedServices.pools.selection.get',
      sharedMachineAccess: 'custodian_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(resolveMachineRpcExternalActionEffectV1(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD)).toBe('connectedServices.pools.selection.get');
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth', rpcClassification: 'internal_only',
      sharedMachineAccess: 'custodian_only', scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1)).toBeNull();
  });
  it('projects only accepted handoff TARGET continuations onto the exact private Workspace Sync phases', async () => {
    const { resolveMachineRpcExternalActionEffectV1, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-continuation', binding: {
      accountId: 'requester', principalId: 'requester', credentialId: '11111111-1111-4111-8111-111111111111',
      grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: `srv_${'a'.repeat(32)}`,
      machineId: 'shared-target-child', installationId: 'target-installation', custodianAccountId: 'custodian',
      actionId: 'session.handoff.prepare_target', requestId: 'original-request', requestEnvelopeDigest: 'b'.repeat(43),
      target: { kind: 'machine', machineId: 'shared-target-child' },
      handoffAdmission: { sessionId: 'moved-session', sourceMachineId: 'original-source', targetMachineId: 'shared-target-child',
        sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
      handoffContinuation: { rootRequestId: 'original-request', rootRequestEnvelopeDigest: 'a'.repeat(43), handoffId: 'accepted-handoff' },
    } }).binding;
    for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE]) {
      expect(resolveMachineRpcExternalActionEffectV1(method, binding)).toBe('session.handoff.prepare_target');
      // Machine Manage covers inspection of the selected destination (owner ruling 2026-10-31).
      // Bootstrap continuations retain their private custody.
      expect(resolveMachineRpcRoutePolicy(method).sharedMachineAccess).toBe(
        method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT ? 'manage' : 'custodian_only');
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, handoffContinuation: undefined })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, machineId: 'foreign-target' })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, installationId: 'retired-target' })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...binding, actionId: 'session.handoff.commit' })).toBeNull();
    }
    expect(resolveMachineRpcExternalActionEffectV1(RPC_METHODS.DAEMON_WORKSPACE_SYNC_HANDOFF_SOURCE_PHASE, binding)).toBeNull();
  });

  it('projects Home-minted session.handoff source roots onto target bootstrap prepare/release while keeping replacement preflight continuation-only and raw RPCs custodian_only', async () => {
    const { resolveMachineRpcExternalActionEffectV1, resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    const sourceRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-handoff-root', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: `srv_${'a'.repeat(32)}`,
      machineId: 'original-source', installationId: 'source-installation', custodianAccountId: 'requester',
      actionId: 'session.handoff', requestId: 'original-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'original-source' },
      handoffAdmission: { sessionId: 'moved-session', sourceMachineId: 'original-source', targetMachineId: 'shared-target-child',
        sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
    } }).binding;
    const selectedTarget = { machineId: 'shared-target-child', installationId: 'target-installation' };
    for (const method of [RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE]) {
      expect(resolveMachineRpcRoutePolicy(method).sharedMachineAccess).toBe('custodian_only');
      expect(resolveMachineRpcExternalActionEffectV1(method)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, sourceRoot, selectedTarget)).toBe('session.handoff.prepare_target');
      expect(resolveMachineRpcExternalActionEffectV1(method, sourceRoot)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, sourceRoot, { ...selectedTarget, machineId: 'foreign-target' })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, sourceRoot, { ...selectedTarget, installationId: 'wrong-target-installation' })).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...sourceRoot, handoffAdmission: undefined }, selectedTarget)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...sourceRoot, machineId: 'foreign-source' }, selectedTarget)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, { ...sourceRoot, installationId: 'wrong-source-installation' }, selectedTarget)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, {
        ...sourceRoot,
        handoffContinuation: { rootRequestId: 'original-request', rootRequestEnvelopeDigest: 'a'.repeat(43), handoffId: 'accepted-handoff' },
      }, selectedTarget)).toBeNull();
      expect(resolveMachineRpcExternalActionEffectV1(method, {
        ...sourceRoot,
        handoffPreflight: { rootRequestId: 'original-request', rootRequestEnvelopeDigest: 'a'.repeat(43) },
      }, selectedTarget)).toBeNull();
    }
    expect(resolveMachineRpcExternalActionEffectV1(
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, sourceRoot, selectedTarget,
    )).toBeNull();
  });

  it('maps native approved replay only to the exact fresh reviewer decision root', async () => {
    const protocol = await import('./routePolicyV1');
    const resolve = Reflect.get(protocol, 'resolveMachineRpcExternalActionEffectV1') as (method: string, binding: unknown) => string | null;
    const reviewer = { actionId: 'approval.request.decide', accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      machineId: 'target', installationId: 'target-installation', target: { kind: 'machine', machineId: 'target' } };
    const method = RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED;
    expect(resolve(method, reviewer)).toBe('approval.request.decide');
    expect(resolve(method, { ...reviewer, authentication: undefined, principalId: 'bob',
      credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1 }))
      .toBe('approval.request.decide');
    for (const unsafe of [undefined, { ...reviewer, actionId: 'session.spawn_new' },
      { ...reviewer, target: { kind: 'machine', machineId: 'elsewhere' } },
      { ...reviewer, sessionActionOrigin: { caller: { kind: 'session' } }, sessionActionSource: { machineId: 'source' } },
      { ...reviewer, workflowActionOrigin: { runId: 'source-run' } },
      { ...reviewer, handoffContinuation: { handoffId: 'handoff' } },
      { ...reviewer, managedContinuation: { managedId: 'managed' } },
      { ...reviewer, authentication: { kind: 'terminal' } }]) {
      expect(resolve(method, unsafe)).toBeNull();
    }
  });
  it('admits terminal withdrawal roots without granting approval or changing their requester', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'withdraw-root', binding: {
      accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'terminal', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'approval.request.decide', requestId: 'withdraw', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    const method = RPC_METHODS.APPROVAL_REQUEST_DECIDE;
    for (const decision of ['reject', 'cancel'] as const) {
      const withdrawal = { ...binding, approvalDecisionAdmission: { artifactId: 'own-pending', decision } };
      expect(resolve(method, withdrawal)).toBe('approval.request.decide');
      expect(resolve(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, withdrawal)).toBeNull();
      expect(resolve(method, { ...withdrawal, workflowActionOrigin: { runId: 'run', requestId: 'withdraw' } })).toBeNull();
      expect(resolve(method, { ...withdrawal, target: { kind: 'machine', machineId: 'another-machine' } })).toBeNull();
    }
    expect(resolve(method, binding)).toBeNull();
    expect(resolve(method, { ...binding, approvalDecisionAdmission: { artifactId: 'own-pending', decision: 'approve' } })).toBeNull();
  });
  it('maps private handoff resume and custody observation only with the captured target continuation', async () => {
    const protocol = await import('./routePolicyV1');
    const resolve = Reflect.get(protocol, 'resolveMachineRpcExternalActionEffectV1') as (
      method: string, binding: unknown) => string | null;
    expect(typeof resolve).toBe('function');
    const binding = { actionId: 'session.spawn_new', machineId: 'target', installationId: 'target-installation',
      handoffAdmission: { sessionId: 'same-session', sourceMachineId: 'source', targetMachineId: 'target',
        sourceInstallationId: 'source-installation', targetInstallationId: 'target-installation' },
      handoffContinuation: { rootRequestId: 'root-request', rootRequestEnvelopeDigest: 'a'.repeat(43), handoffId: 'handoff' } };
    for (const method of [RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE]) {
      expect(resolve(method, binding)).toBe('session.spawn_new');
      const root = { ...binding, actionId: 'session.handoff', machineId: 'source', installationId: 'source-installation',
        handoffContinuation: undefined };
      const projectRoot = resolve as (method: string, binding: unknown, target: unknown) => string | null;
      expect(projectRoot(method, root, { machineId: 'target', installationId: 'target-installation' })).toBe('session.spawn_new');
      expect(resolve(method, { ...binding, handoffContinuation: undefined })).toBeNull();
      expect(resolve(method, { ...binding, machineId: 'source', installationId: 'source-installation' })).toBeNull();
    }
    expect(resolve(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE, binding)).toBeNull();
    expect(resolve(RPC_METHODS.DAEMON_SPAWN_SESSION_ABANDON, binding)).toBeNull();
  });
  it.each(['scm.hostingRepository.resolveAddress', 'scm.repository.discover'] as const)('admits %s as the canonical read Action through shared Machine Use', async actionSpecId => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const method = getActionSpec(actionSpecId).bindings!.rpcMethod!;
    expect(Object.values(RPC_METHODS)).toContain(method);
    expect(resolveMachineRpcGovernance(method)).toEqual({
      rpcClassification: 'action_spec_bound', actionSpecId,
    });
    expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'ambiguous', sharedMachineAccess: 'use',
      rpcClassification: 'action_spec_bound', actionSpecId,
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
  });
  it('admits requester-scoped operation reads and cancellation through Machine Use', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const methods of [ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2]) {
      for (const [key, actionSpecId] of [['list', 'action.operations.list'], ['get', 'action.operations.get']] as const) {
        expect(resolveMachineRpcGovernance(methods[key])).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId });
        expect(protocol.resolveMachineRpcRoutePolicy(methods[key])).toMatchObject({
          routeClass: 'server_required', serverRequiredReason: 'auth', sharedMachineAccess: 'use',
          rpcClassification: 'action_spec_bound', actionSpecId,
          scope: { accountRequired: true, machineRequired: true, serverRequired: true },
        });
        expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(methods[key])).toBeNull();
      }
    }
    expect(protocol.resolveMachineRpcRoutePolicy(ACTION_OPERATION_RPC_METHODS_V1.cancel)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth', sharedMachineAccess: 'use',
      rpcClassification: 'action_spec_bound', actionSpecId: 'action.operations.cancel',
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(ACTION_OPERATION_RPC_METHODS_V1.cancel)).toBeNull();
  });
  it('admits retained-resource controls through current Manage without making them direct or Runner authority', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const id of ['machines.managed.power.set', 'machines.managed.retention.update', 'machines.managed.delete', 'machines.managed.controller.update', 'machines.managed.retire'] as const) {
      const method = getActionSpec(id).bindings!.rpcMethod!;
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', sharedMachineAccess: 'manage', rpcClassification: 'action_spec_bound', actionSpecId: id,
      });
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
    }
  });
  it('admits all semantic filesystem Actions through verified Account and exact Machine ingress', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const id of ['daemon.filesystem.createDirectory', 'daemon.filesystem.rename', 'daemon.filesystem.delete',
      'daemon.filesystem.copy', 'daemon.filesystem.upload', 'daemon.filesystem.download', 'daemon.filesystem.transfer.cancel'] as const) {
      const method = getActionSpec(id).bindings!.rpcMethod!;
      expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId: id });
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', serverRequiredReason: 'auth', sharedMachineAccess: 'use',
        rpcClassification: 'action_spec_bound', actionSpecId: id,
        scope: { accountRequired: true, machineRequired: true, serverRequired: true },
      });
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBe(
        id === 'daemon.filesystem.upload' || id === 'daemon.filesystem.download'
          || id === 'daemon.filesystem.transfer.cancel' ? null : 'submitAgentInput',
      );
    }
    // The rooted new copy alias must not gain broader direct/Runner authority
    // than the incumbent raw filesystem mutation corridor.
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.COPY_PATH)).toMatchObject({
      ...protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.RENAME_PATH), method: RPC_METHODS.COPY_PATH,
    });
  });
  it('keeps selected-service admission internal and server-routed with shared Machine use', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const method = 'daemon.localServices.preview.admission';
    expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth', rpcClassification: 'internal_only',
      sharedMachineAccess: 'use',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
  });
  it('classifies Open and its source-host Sync effect under one server-routed Project Action', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const method of [RPC_METHODS.PROJECTS_OPEN, RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN]) {
      expect(resolveMachineRpcGovernance(method)).toEqual({ rpcClassification: 'action_spec_bound', actionSpecId: 'projects.open' });
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', serverRequiredReason: 'auth', rpcClassification: 'action_spec_bound',
        actionSpecId: 'projects.open', sharedMachineAccess: method === RPC_METHODS.PROJECTS_OPEN ? 'use' : 'custodian_only',
        scope: { accountRequired: true, machineRequired: true, serverRequired: true },
      });
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
    }
  });
  it('keeps Machine access-loss cleanup server-origin and custodian-only', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const policy = protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS);
    expect(policy).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth',
      rpcClassification: 'internal_only', sharedMachineAccess: 'custodian_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.isMachineRpcDirectRoutePolicy(policy)).toBe(false);
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS)).toBeNull();
  });
  it('separates Machine use, infrastructure management and private custodian operations', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const method of [RPC_METHODS.DAEMON_TERMINAL_ENSURE, RPC_METHODS.DAEMON_TERMINAL_LIST,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK, RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT,
      RPC_METHODS.DAEMON_TERMINAL_INPUT, RPC_METHODS.DAEMON_TERMINAL_RESIZE,
      RPC_METHODS.DAEMON_TERMINAL_CLOSE, RPC_METHODS.DAEMON_TERMINAL_RESTART]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({ sharedMachineAccess: 'use' });
    }
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.STOP_DAEMON)).toMatchObject({ sharedMachineAccess: 'manage' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET)).toMatchObject({ sharedMachineAccess: 'manage' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_REGISTRIES_FETCH)).toMatchObject({ sharedMachineAccess: 'use' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_MATERIALIZE)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)).toMatchObject({ sharedMachineAccess: 'use', actionSpecId: 'machines.runs.list' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET)).toMatchObject({ sharedMachineAccess: 'use' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SPAWN_HAPPY_SESSION)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT)).toMatchObject({ sharedMachineAccess: 'use', routeClass: 'server_required', rpcClassification: 'internal_only' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SESSION_FORK_PROVIDER_SAFE)).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    expect(protocol.resolveMachineRpcRoutePolicy('not.registered')).toMatchObject({ sharedMachineAccess: 'custodian_only' });
  });
  it('requires Manage for Machine execution and control without upgrading Project execution or private Account access', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    for (const method of [RPC_METHODS.BASH, 'machines.command.run', RPC_METHODS.MACHINES_SERVICE_EXEC, RPC_METHODS.MACHINES_SERVICE_CONTROL,
      RPC_METHODS.MACHINES_REBOOT, RPC_METHODS.MACHINE_ADMIN_ACCESS_SET, RPC_METHODS.MACHINES_REACHABILITY_CONFIGURE,
      RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO, RPC_METHODS.MACHINES_GUARD_SESSION_CEILING_SET,
      RPC_METHODS.MACHINES_RESOURCES_POLICY_SET, 'machines.setup.plan', 'machines.setup.apply', 'machines.setup.remove',
      RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE]) {
      expect(resolveMachineRpcRoutePolicy(method), method).toMatchObject({ sharedMachineAccess: 'manage' });
    }
    for (const method of [RPC_METHODS.DAEMON_PROJECTS_SCRIPT_RUN, RPC_METHODS.DAEMON_PROJECTS_COMPUTE_EXEC,
      RPC_METHODS.DAEMON_TERMINAL_ENSURE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_OPEN_PREVIEW, RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_FORGET,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_COPY_URL, RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_TERMINATE_DETECTED]) {
      expect(resolveMachineRpcRoutePolicy(method), method).toMatchObject({ sharedMachineAccess: 'use' });
    }
    for (const method of [RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE]) {
      expect(resolveMachineRpcRoutePolicy(method), method).toMatchObject({ sharedMachineAccess: 'custodian_only' });
    }
  });
  it('admits requester-scoped Agent installation at Use while preserving internal Action routing', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_AGENTS_INSTALL_START))
      .toMatchObject({ sharedMachineAccess: 'use', rpcClassification: 'internal_only' });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL))
      .toMatchObject({ sharedMachineAccess: 'use', rpcClassification: 'internal_only' });
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.CAPABILITIES_INVOKE)).toMatchObject({ sharedMachineAccess: 'use' });
    for (const actionId of ['machines.agents.install', 'machines.agents.uninstall'] as const) {
      expect(getActionSpec(actionId).bindings?.rpcMethod).toBe(RPC_METHODS.DAEMON_AGENTS_INSTALL_START);
    }
    expect(getActionSpec('machines.capabilities.install').bindings?.rpcMethod).toBe(RPC_METHODS.CAPABILITIES_INVOKE);
  });
  it('keeps shared execution methods bound to their exact original Action and Machine', async () => {
    const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
    const original = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'installed-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 1 },
      serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'machines.agents.install', requestId: 'install', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } }).binding;
    for (const [method, actionId] of [[RPC_METHODS.DAEMON_AGENTS_INSTALL_START, 'machines.agents.install'],
      [RPC_METHODS.DAEMON_AGENTS_INSTALL_START, 'machines.agents.uninstall'],
      [RPC_METHODS.CAPABILITIES_INVOKE, 'machines.capabilities.install'],
      [RPC_METHODS.CAPABILITIES_INVOKE, 'action.operations.task.respond'],
      [RPC_METHODS.BASH, 'machines.command.run']] as const) {
      const binding = { ...original, actionId };
      expect(resolve(method, binding), actionId).toBe(actionId);
      expect(resolve(method)).toBeNull();
      expect(resolve(method, { ...binding, actionId: 'machines.setup.apply' })).toBeNull();
      expect(resolve(method, { ...binding, target: { kind: 'machine', machineId: 'foreign' } })).toBeNull();
      expect(resolve(method, binding, { machineId: 'machine', installationId: 'replacement' })).toBeNull();
    }
  });
  it('declares passive service reads separately from saved watches and raw Deployment execution', async () => {
    const { resolveMachineRpcRoutePolicy: resolve } = await import('./routePolicyV1');
    for (const method of [RPC_METHODS.MACHINES_SERVICE_LIST, RPC_METHODS.MACHINES_SERVICE_DISCOVERY, RPC_METHODS.MACHINES_SERVICE_DETAIL]) {
      expect(resolve(method), method).toMatchObject({ sharedMachineAccess: 'use', rpcClassification: 'action_spec_bound' });
    }
    for (const method of [RPC_METHODS.MACHINES_SERVICE_WATCH, RPC_METHODS.MACHINES_SERVICE_UNWATCH]) {
      expect(resolve(method), method).toMatchObject({ sharedMachineAccess: 'manage', rpcClassification: 'action_spec_bound' });
    }
    expect(resolve(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD)).toMatchObject({ routeClass: 'server_required',
      sharedMachineAccess: 'manage', rpcClassification: 'internal_only' });
    expect(resolve(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD).actionSpecId).toBeUndefined();
  });
  it('keeps session role, notes and runtime mutations on the exact Session server route without granting Runner Machine access', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const method of [
      SESSION_RPC_METHODS.SESSION_ROLE_SET,
      SESSION_RPC_METHODS.SESSION_ROLES_CONFIGURATION_SET,
      SESSION_RPC_METHODS.SESSION_ROLES_OVERRIDE_SET,
      SESSION_RPC_METHODS.SESSION_ROLES_OVERRIDE_CLEAR,
      SESSION_RPC_METHODS.SESSION_ROLES_ADD,
      SESSION_RPC_METHODS.SESSION_ROLES_REMOVE,
      SESSION_RPC_METHODS.SESSION_NOTES_SET,
      SESSION_RPC_METHODS.SESSION_ROLES_APPLY_TO_REPORTS,
      SESSION_RPC_METHODS.SESSION_WORKFLOW_STEP_WITHDRAW,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', serverRequiredReason: 'durable_session_write',
        scope: { accountRequired: true, machineRequired: true, serverRequired: true },
      });
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
    }
  });

  it('keeps plugin catalog freshness on the owner Session route without granting direct or Runner Machine authority', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const method = SESSION_RPC_METHODS.SESSION_PLUGIN_CATALOG_INVALIDATE_V1;
    const policy = protocol.resolveMachineRpcRoutePolicy(method);
    expect(policy).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth',
      sharedMachineAccess: 'custodian_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.isMachineRpcDirectRoutePolicy(policy)).toBe(false);
    expect(protocol.validateMachineRpcGrantAllowedMethods([method])).toEqual({
      ok: false, reasonCode: 'machine_rpc_method_server_required', method,
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
    expect(protocol.resolveMachineRpcExternalActionEffectV1(method)).toBeNull();
    expect(resolveSocketRpcSessionAuthorization(`session-1:${method}`)).toEqual({
      method, authority: 'sessionOwner', routeToSessionOwnerDaemon: true,
    });
  });

  it('lets every signed SCM Action spend its own Machine method and no other', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const actions = listActionSpecRpcRegistrations().filter(({ id }) => id.startsWith('scm.'));
    const binding = (actionId: string) => ({ actionId, target: { kind: 'machine', machineId: 'machine' } }) as Parameters<
      typeof protocol.resolveMachineRpcExternalActionEffectV1>[1];
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.filter(({ id, bindings }) =>
      protocol.resolveMachineRpcExternalActionEffectV1(bindings.rpcMethod, binding(id)) !== id).map(({ id }) => id)).toEqual([]);
    expect(protocol.resolveMachineRpcExternalActionEffectV1(RPC_METHODS.SCM_REMOTE_PUSH, binding('scm.commit.create'))).toBeNull();
    expect(protocol.resolveMachineRpcExternalActionEffectV1(RPC_METHODS.SCM_COMMIT_CREATE, binding('scm.status.snapshot'))).toBeNull();
    // An unsigned call still names no Action.
    expect(protocol.resolveMachineRpcExternalActionEffectV1(RPC_METHODS.SCM_COMMIT_CREATE)).toBeNull();
  });

  it('binds SCM comparison operations to their existing Action authority without opening direct or Runner routes', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    const methods = [
      [RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, 'scm.diffSummary.capture'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_EDIT, 'scm.diffSummary.result.edit'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_UNDO, 'scm.diffSummary.result.undo'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_DELETE, 'scm.diffSummary.result.delete'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_CLEAR, 'scm.diffSummary.result.clear'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_REFINE, 'scm.diffSummary.refine'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_ADD_OUTPUTS, 'scm.diffSummary.addOutputs'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS, 'scm.diffSummary.discuss'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_MARK, 'scm.diffSummary.reviewed.mark'],
      [RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_UNMARK, 'scm.diffSummary.reviewed.unmark'],
      [RPC_METHODS.SCM_COMMIT_RESOLVE_OUTCOME, 'scm.commit.resolveOutcome'],
      [RPC_METHODS.SCM_COMMIT_UNDO_LAST, 'scm.commit.undoLast'],
    ] as const;
    for (const [method, actionSpecId] of methods) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', rpcClassification: 'action_spec_bound', actionSpecId,
      });
      if (method === RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_MARK
        || method === RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_UNMARK) {
        expect(protocol.resolveMachineRpcRoutePolicy(method).sharedMachineAccess).toBe('custodian_only');
      }
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBeNull();
    }
  });
  it('keeps explicit machine log reads on the classified Account and Machine server route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    expect(protocol.resolveMachineRpcRoutePolicy('daemon.session.log.tail')).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'ambiguous',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority('daemon.session.log.tail')).toBeNull();
    for (const method of [RPC_METHODS.DAEMON_SESSION_LOG_TAIL, RPC_METHODS.SESSION_LOG_TAIL,
      RPC_METHODS.BUGREPORT_GET_LOG_TAIL, RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', requesterExecutionIsolationRequired: true,
      });
    }
  });

  it('requires requester enforcement for the executable and file-mutating capability invocation family', async () => {
    const { resolveMachineRpcRoutePolicy } = await import('./routePolicyV1');
    for (const method of [RPC_METHODS.CAPABILITIES_INVOKE, RPC_METHODS.CAPABILITIES_DETECT]) {
      expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', requesterExecutionIsolationRequired: true,
      });
    }
    expect(resolveMachineRpcRoutePolicy(RPC_METHODS.CAPABILITIES_DESCRIBE).requesterExecutionIsolationRequired)
      .not.toBe(true);
  });

  it('admits session-filtered browser view discovery through exact-machine internal transport', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    expect(resolveMachineRpcGovernance(RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toEqual({ rpcClassification: 'internal_only', agentMachineReach: 'drive' });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_BROWSER_VIEW_LIST)).toMatchObject({
      routeClass: 'direct_ephemeral', rpcClassification: 'internal_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: false },
    });
  });
  it('keeps daemon_voice_audio as an RPC fallback classification outside peer media flows', () => {
    expect(PeerFlowKindV1Schema.safeParse('daemon_voice_audio').success).toBe(false);
    expect(PeerFlowKindV1Schema.safeParse('voice_media').success).toBe(true);
  });

  it('keeps guard notice writes on the current Account and Session server route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    expect(resolveMachineRpcGovernance(SESSION_RPC_METHODS.SESSION_GUARD_NOTICE)).toEqual({ rpcClassification: 'internal_only', agentMachineReach: 'drive' });
    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.SESSION_GUARD_NOTICE)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'durable_session_write', rpcClassification: 'internal_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(SESSION_RPC_METHODS.SESSION_GUARD_NOTICE)).toBeNull();
  });

  it('classifies every deployed RPC and session RPC method exactly once', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('validateMachineRpcRoutePolicies');
    if ('importError' in protocol) throw protocol.importError;

    const result = protocol.validateMachineRpcRoutePolicies();

    expect(result.missingMethods).toEqual([]);
    expect(result.unknownMethods).toEqual([]);
    expect(result.duplicateMethods).toEqual([]);
    expect(result.invalidMethods).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('keeps workspace content search on the Account and Machine server route with its read Action authority', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    expect(resolveMachineRpcGovernance(RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH)).toEqual({
      rpcClassification: 'action_spec_bound', actionSpecId: 'workspace.files.search',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'ambiguous',
      rpcClassification: 'action_spec_bound', actionSpecId: 'workspace.files.search',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
  });

  it('classifies language intelligence reads and restart at their Machine transport authority', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;
    for (const method of ['daemon.lsp.sync.v1', 'daemon.lsp.query.v1', 'daemon.lsp.watch.v1']) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', serverRequiredReason: 'ambiguous', rpcClassification: 'internal_only',
        scope: { accountRequired: true, machineRequired: true, serverRequired: true },
      });
    }
    expect(protocol.resolveMachineRpcRoutePolicy('daemon.lsp.restart.v1')).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'destructive_or_recovery_mutation',
      rpcClassification: 'action_spec_bound', actionSpecId: 'code.restart',
    });
    for (const [method, actionSpecId] of [
      ['daemon.lsp.format.apply.v1', 'code.format.apply'],
      ['daemon.lsp.imports.organize.apply.v1', 'code.imports.organize'],
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required', serverRequiredReason: 'destructive_or_recovery_mutation',
        rpcClassification: 'action_spec_bound', actionSpecId,
      });
    }
  });

  it('keeps durable session writes and unknown methods server-routed by default', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'durable_session_write',
    });
    for (const method of [
      RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
      RPC_METHODS.SESSION_FORK_PROVIDER_SAFE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'durable_session_write',
      });
    }
    expect(protocol.resolveMachineRpcRoutePolicy('not.registered')).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'unclassified',
    });
    expect(protocol.resolveMachineRpcRoutePolicy('not.registered').requesterExecutionIsolationRequired).toBeUndefined();
    // The supported predecessor registered this retired raw Session method.
    // Protection does not restore registration or grant shared/direct access.
    expect(protocol.resolveMachineRpcRoutePolicy('ripgrep')).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'unclassified',
      sharedMachineAccess: 'custodian_only',
      requesterExecutionIsolationRequired: true,
    });
  });

  it('routes approved Artifact replay through authenticated server authority to its exact daemon', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'auth',
      rpcClassification: 'internal_only',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      },
    });
  });

  it('keeps pending-message Composer admission on the exact Session server route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1,
      SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'durable_session_write',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: true,
        }),
      });
    }
  });

  it('keeps private Team credential source reads behind the custodian Account server route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_REQUEST_POLICY_SUPPORT,
      RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE,
      RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'ambiguous',
        rpcClassification: 'internal_only',
        sharedMachineAccess: 'custodian_only',
        scope: {
          accountRequired: true,
          machineRequired: true,
          serverRequired: true,
        },
      });
    }
  });

  it('keeps daemon Voice settings Actions on the authenticated local-mutation route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_VOICE_SPEECH_SETTINGS_ACTION_EXECUTE,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'destructive_or_recovery_mutation',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      }),
    });
  });

  it('keeps detached Execution Run permission responses on the authenticated exact-Machine server route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'destructive_or_recovery_mutation',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      },
    });
  });

  it('keeps live Execution Run broker-currentness resolution on the authenticated Session-owner route', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(
      SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'auth',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      },
    });
  });

  it('classifies private Session spawn lifecycle transports as internal-only', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.SPAWN_HAPPY_SESSION,
      RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
    ]) {
      expect(resolveMachineRpcGovernance(method)).toEqual({
        rpcClassification: 'internal_only', agentMachineReach: 'drive',
      });
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        rpcClassification: 'internal_only',
      });
    }
  });

  it('classifies the public Session creation Action as a server-routed ActionSpec method', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(resolveMachineRpcGovernance(RPC_METHODS.SESSION_SPAWN_NEW)).toEqual({
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.spawn_new',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SESSION_SPAWN_NEW)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'durable_session_write',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.spawn_new',
    });
  });

  it('routes Workflow requester custody for Machine Use without opening raw Session spawn', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy('daemon.workflowRequesterCustody.v1')).toMatchObject({
      routeClass: 'server_required', sharedMachineAccess: 'use', rpcClassification: 'internal_only',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SESSION_SPAWN_NEW)).toMatchObject({
      sharedMachineAccess: 'custodian_only',
    });
  });

  it('keeps route-independent direct import abort authenticated through the server control plane', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'server_persistence',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      }),
    });
  });

  it('keeps Composer media capability negotiation, custody claim, and completed release on the server transfer-control route', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1,
      RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CLAIM,
      RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_RELEASE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'server_persistence',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: true,
        }),
      });
    }
  });

  it('publishes the exact Session authority for the reusable Runner Machine service surface', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.READ_FILE,
      RPC_METHODS.LIST_DIRECTORY,
      RPC_METHODS.GET_DIRECTORY_TREE,
      RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS,
      RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY,
      RPC_METHODS.STAT_FILE,
      RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
      RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
      RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE,
      RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_COPY_URL,
      RPC_METHODS.DAEMON_TERMINAL_LIST,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK,
    ]) {
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBe('readTranscript');
    }
    for (const method of [
      RPC_METHODS.WRITE_FILE,
      RPC_METHODS.CREATE_DIRECTORY,
      RPC_METHODS.RENAME_PATH,
      RPC_METHODS.DELETE_PATH,
      RPC_METHODS.COPY_PATH,
      RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY,
      RPC_METHODS.DAEMON_FILESYSTEM_RENAME,
      RPC_METHODS.DAEMON_FILESYSTEM_DELETE,
      RPC_METHODS.DAEMON_FILESYSTEM_COPY,
      RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
      RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
      RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE,
      RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_REVOKE,
      RPC_METHODS.DAEMON_TERMINAL_ENSURE,
      RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT,
      RPC_METHODS.DAEMON_TERMINAL_INPUT,
      RPC_METHODS.DAEMON_TERMINAL_RESIZE,
      RPC_METHODS.DAEMON_TERMINAL_CLOSE,
      RPC_METHODS.DAEMON_TERMINAL_RESTART,
    ]) {
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBe('submitAgentInput');
    }
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(
      RPC_METHODS.DAEMON_SESSION_FOLLOW_SOURCE_KEY_PREPARE,
    )).toBe('followSourceKeyPreparation');
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(RPC_METHODS.STOP_SESSION)).toBe('stopSession');
    for (const method of [
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE,
    ]) {
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(method)).toBe('manageAccess');
    }
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(RPC_METHODS.STOP_DAEMON)).toBeNull();
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority('unknown.method')).toBeNull();
    expect(resolveEphemeralRunnerMachineRpcAuthorityFromRpcSubpath(RPC_METHODS.READ_FILE))
      .toBe('readTranscript');
  });

  it('derives every restricted Runner authority from the canonical route policy rows', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    // `routePolicyV1` is the sole classifier: a method is Runner-reachable
    // because its own policy row says so, never because a second map lists it.
    const classified = protocol.MACHINE_RPC_ROUTE_POLICIES
      .filter((policy) => policy.ephemeralRunnerAuthority !== undefined);
    expect(classified.length).toBeGreaterThan(0);
    for (const policy of protocol.MACHINE_RPC_ROUTE_POLICIES) {
      expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(policy.method))
        .toBe(policy.ephemeralRunnerAuthority ?? null);
    }
  });

  it('keeps quota recovery, connected-service auth, and terminal composer controls server-routed', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION,
      SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY,
      SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'auth',
        scope: expect.objectContaining({
          serverRequired: true,
        }),
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT,
      SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method).sharedMachineAccess).toBe('custodian_only');
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'billing',
        scope: expect.objectContaining({
          serverRequired: true,
        }),
      });
    }

    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'destructive_or_recovery_mutation',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.terminalComposer.clear',
      scope: expect.objectContaining({
        serverRequired: true,
      }),
    });

    expect(protocol.resolveMachineRpcRoutePolicy(
      SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'destructive_or_recovery_mutation',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.pendingInput.interruptAndRun',
      scope: expect.objectContaining({
        serverRequired: true,
      }),
    });

    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_CONNECTED_SERVICE_QUOTA_RECOVERY_CREDIT_CONSUME,
    )).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'billing',
      sharedMachineAccess: 'custodian_only',
      scope: expect.objectContaining({
        serverRequired: true,
      }),
    });
  });

  it('marks only explicitly proven daemon-local status methods direct eligible', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_MEMORY_STATUS)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'memory.status',
      scope: expect.objectContaining({
        machineRequired: true,
        accountRequired: true,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SCM_COMMIT_CREATE)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'destructive_or_recovery_mutation',
    });
  });

  it('classifies plugin artifact, composer-input, and simulator preview RPCs as direct internal daemon transports', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_PLUGIN_UI_ARTIFACT_BYTES_READ,
      RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH,
      RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT,
      RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT,
      RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }
  });

  it('routes transient connected-account form option reads directly without advertising account authority', async () => {
    const protocol = await importRpcPolicy();
    if ('importError' in protocol) throw protocol.importError;

    expect(resolveMachineRpcGovernance(
      RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE,
    )).toEqual({ rpcClassification: 'internal_only', agentMachineReach: 'drive' });
    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE,
    )).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
    });
  });

  it('keeps browser context dispatch direct and internal', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_BROWSER_CONTEXT_DISPATCH)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
  });

  it('routes daemon-local plugin settings reads and revision watches and writes directly', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_WATCH)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_PLUGIN_COLLECTION_CANDIDATE_PREPARATION_EXECUTE,
    )).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SECRET_STATUS)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SECRET_SET)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
  });

  it('routes exact-machine plugin invocation log reads directly with no server persistence', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(resolveMachineRpcGovernance(
      RPC_METHODS.DAEMON_PLUGIN_INVOCATION_LOGS_READ,
    )).toEqual({ rpcClassification: 'internal_only', agentMachineReach: 'outside' });
    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_PLUGIN_INVOCATION_LOGS_READ,
    )).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
    });
  });

  it('does not classify the retired host-private plugin install decision route', async () => {
    expect(Object.values(RPC_METHODS)).not.toContain('daemon.plugins.install.review.decide');

    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy('daemon.plugins.install.review.decide')).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'advisory_unclassified',
      serverRequiredReason: 'unclassified',
    });
  });

  it('routes daemon-local plugin discovery and rendering reads, mutations and actions directly', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_GET,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_MUTATE,
      RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }
  });

  it('routes exact-machine Voice diagnostics reads and local policy, deletion, and export lifecycle mutations directly', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_STATUS,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_CHUNK,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_CONFIGURE,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_DELETE_ALL,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_REVOKE_CAPTURE,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_INIT,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_FINALIZE,
      RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_ABORT,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }
  });

  it('keeps verdict-free Pending wake discovery and publication on the authenticated exact-session route', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1,
      SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'pending_queue',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: true,
        }),
      });
    }
  });

  it('keeps managed-service reads and custody on the authenticated exact-session route', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_OPEN_V1,
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_NEXT_V1,
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_CANCEL_V1,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'auth',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: true,
        }),
      });
    }
    const custodyMethod = SESSION_RPC_METHODS.SESSION_MANAGED_SERVICES_CUSTODY_V1;
    expect(protocol.resolveMachineRpcRoutePolicy(custodyMethod)).toMatchObject({
      routeClass: 'server_required', serverRequiredReason: 'auth',
      rpcClassification: 'internal_only', sharedMachineAccess: 'custodian_only',
      scope: { accountRequired: true, machineRequired: true, serverRequired: true },
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(custodyMethod)).toBeNull();
    expect(resolveSocketRpcSessionAuthorization(`session-1:${custodyMethod}`)).toEqual({
      method: custodyMethod, authority: 'sessionOwner', routeToSessionOwnerDaemon: true,
    });
  });

  it('routes signed live-stream relay start directly under signed authority', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START)).toMatchObject({
      routeClass: 'direct_ephemeral',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      }),
    });
  });

  it('keeps per-session runner restart on the server route because authorization depends on session access', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'internal_only',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      }),
    });
  });

  it('keeps Local Services reads and launcher execution direct', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_COPY_URL,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_OPEN_PREVIEW,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_REGISTER_PREVIEW,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_HISTORY_CLEAR,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }
  });

  it('keeps private preview lifecycle mutations direct and internal', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE,
      RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_REVOKE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
      });
    }
  });

  it('rejects direct route rows that still carry advisory governance', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('validateMachineRpcRoutePolicies');
    if ('importError' in protocol) throw protocol.importError;

    const directAdvisoryPolicy = {
      method: RPC_METHODS.DAEMON_MEMORY_STATUS,
      routeClass: 'direct_ephemeral',
      rationale: 'fixture direct route with missing A.12.0 governance',
      ownerPacket: 'PMS-5',
      rpcClassification: 'advisory_unclassified',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
    } as const;

    const result = protocol.validateMachineRpcRoutePolicies([directAdvisoryPolicy]);

    expect(result.ok).toBe(false);
    expect(result.invalidMethods).toContain(RPC_METHODS.DAEMON_MEMORY_STATUS);
  });

  it('rejects direct grant scopes for direct rows without accepted governance', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('validateMachineRpcGrantAllowedMethods');
    if ('importError' in protocol) throw protocol.importError;

    const directAdvisoryPolicy = {
      method: RPC_METHODS.DAEMON_MEMORY_STATUS,
      routeClass: 'direct_ephemeral',
      rationale: 'fixture direct route with missing A.12.0 governance',
      ownerPacket: 'PMS-5',
      rpcClassification: 'advisory_unclassified',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
    } as const;

    expect(protocol.validateMachineRpcGrantAllowedMethods(
      [RPC_METHODS.DAEMON_MEMORY_STATUS],
      [directAdvisoryPolicy],
    )).toEqual({
      ok: false,
      reasonCode: 'machine_rpc_requires_pms5_classification',
      method: RPC_METHODS.DAEMON_MEMORY_STATUS,
    });
  });

  it('identifies ActionSpec-backed external session RPC methods even when they stay server-routed', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'sessions.external.follow',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'sessions.external.unfollow',
    });

    // The released `daemon.directSessions.candidate.delete` spelling dispatches
    // the same canonical Action through the ActionSpec alias, so mediation must
    // classify it identically to canonical delete. Left unmapped it degrades to
    // `advisory_unclassified`/`unclassified`, which loses the Action binding the
    // destructive mutation is governed by and makes the released method the one
    // external-session row this table cannot classify.
    for (const method of [
      RPC_METHODS.DAEMON_EXTERNAL_SESSION_CANDIDATE_DELETE,
      RPC_METHODS.DAEMON_DIRECT_SESSION_CANDIDATE_DELETE_LEGACY,
    ]) {
      expect(resolveMachineRpcGovernance(method)).toEqual({
        rpcClassification: 'action_spec_bound',
        actionSpecId: 'sessions.external.candidate.delete',
      });
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'destructive_or_recovery_mutation',
        rpcClassification: 'action_spec_bound',
        actionSpecId: 'sessions.external.candidate.delete',
      });
    }

    const operationActions = [
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, 'sessions.external.materialize.start'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, 'sessions.external.takeover.start'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_STATUS_GET, 'sessions.external.operation.status.get'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_CANCEL, 'sessions.external.operation.cancel'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME, 'sessions.external.operation.resume'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RETRY, 'sessions.external.operation.retry'],
      [RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_DISCARD, 'sessions.external.operation.discard'],
    ] as const;
    for (const [rpcMethod, actionSpecId] of operationActions) {
      expect(protocol.resolveMachineRpcRoutePolicy(rpcMethod)).toMatchObject({
        routeClass: 'server_required',
        rpcClassification: 'action_spec_bound',
        actionSpecId,
      });
    }
    expect(protocol.resolveMachineRpcRoutePolicy(
      RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3,
    )).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.handoff.prepare_target.resume',
    });
    for (const [method, actionSpecId] of [
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, 'session.handoff'],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3, 'session.handoff.prepare_target'],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3, 'session.handoff.prepare_target_result.get'],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3, 'session.handoff.commit'],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3, 'session.handoff.abort'],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET_V3, 'session.handoff.status.get'],
    ] as const) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        rpcClassification: 'action_spec_bound',
        actionSpecId,
      });
    }
  });

  it('keeps predecessor V2 session handoff routes on their canonical server-scoped policies', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    const canonicalCounterparts = [
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_CONFIRM_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT],
      [RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT],
    ] as const;

    for (const [compatibilityMethod, canonicalMethod] of canonicalCounterparts) {
      const canonicalPolicy = protocol.resolveMachineRpcRoutePolicy(canonicalMethod);
      expect(protocol.resolveMachineRpcRoutePolicy(compatibilityMethod)).toMatchObject({
        routeClass: canonicalPolicy.routeClass,
        serverRequiredReason: canonicalPolicy.serverRequiredReason,
        scope: canonicalPolicy.scope,
      });
    }
  });

  it('identifies attached and detached execution-run governance from A.12 ActionSpec bindings', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.EXECUTION_RUN_START)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'execution.run.start',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(
      SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1,
    )).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'execution.run.ensure_or_start',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'execution.run.stream.read',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'execution.run.wait',
      serverRequiredReason: 'durable_session_write',
      scope: expect.objectContaining({
        accountRequired: true,
        machineRequired: true,
        serverRequired: true,
      }),
    });
  });

  it('identifies A.12 voice cleanup RPC governance as internal-only without making transport direct', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    const methods = [
      RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL,
      RPC_METHODS.DAEMON_INFERENCE_MODELS_LICENSE_ACCEPT,
      RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_CANCEL,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_ABORT,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_CANCEL,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL,
    ];

    for (const method of methods) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        rpcClassification: 'internal_only',
      });
    }
  });

  it('promotes safe heavy daemon voice audio operations only as direct routes with relay caps metadata', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    const methods = [
      RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
      RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH,
    ];

    for (const method of methods) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        scope: expect.objectContaining({
          accountRequired: true,
          machineRequired: true,
          serverRequired: false,
        }),
        relayFallback: {
          flowKind: 'daemon_voice_audio',
          defaultSharedServerMode: 'disabled',
          authorizationRequired: true,
          relayCapsRequired: true,
          meteringRequired: true,
          lifecycleReceiptRequired: true,
          capProfile: 'machine_live_stream_relay_caps_v1',
        },
      });
    }
  });

  it('routes bounded Google audio transfers like the canonical daemon voice transfer family', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    for (const method of [
      RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_INIT,
      RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_CHUNK,
      RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_FINALIZE,
      RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE,
      RPC_METHODS.DAEMON_VOICE_SPEECH_SYNTHESIZE,
      RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_CHUNK,
      RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_FINALIZE,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'direct_ephemeral',
        rpcClassification: 'internal_only',
        relayFallback: expect.objectContaining({
          flowKind: 'daemon_voice_audio',
          defaultSharedServerMode: 'disabled',
          relayCapsRequired: true,
        }),
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_ABORT,
      RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_ABORT,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        rpcClassification: 'internal_only',
        serverRequiredReason: 'destructive_or_recovery_mutation',
      });
    }
  });

  it('keeps provider configuration and external voice provisioning server-routed', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH))
      .toEqual({ ...protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_PROVIDERS_PROBE),
        method: RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH });

    for (const method of [
      RPC_METHODS.DAEMON_PROVIDERS_PROBE,
      RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH,
      RPC_METHODS.DAEMON_PROVIDERS_MODELS,
      RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD,
      RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE,
      RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
      RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS,
      RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'ambiguous',
      });
    }

    for (const method of [
      RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE,
      RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE,
      RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFIRM,
      RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFLICT_CONFIRM,
    ]) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'destructive_or_recovery_mutation',
      });
    }
  });

  it('keeps daemon voice relay fallback disabled until an operator enables it with valid caps', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    expect(protocol).toHaveProperty('resolveMachineRpcRelayFallbackDecision');
    if ('importError' in protocol) throw protocol.importError;

    const policy = protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK);
    const caps = {
      maxBitrateBps: 128_000,
      maxFramesPerSecond: 50,
      maxFrameBytes: 8_192,
      maxDurationMs: 60_000,
      maxTotalBytes: 960_000,
      maxConcurrentStreamsPerAccount: 2,
      maxConcurrentStreamsPerSocket: 1,
      maxConcurrentStreamsPerMachine: 2,
    };

    expect(protocol.resolveMachineRpcRelayFallbackDecision({
      policy,
      deploymentKind: 'shared_server',
      relayEnabled: false,
    })).toEqual({
      ok: false,
      routeKind: 'server_relay',
      reasonCode: 'relay_disabled_by_policy',
    });
    expect(protocol.resolveMachineRpcRelayFallbackDecision({
      policy,
      deploymentKind: 'self_hosted',
      relayEnabled: true,
    })).toEqual({
      ok: false,
      routeKind: 'server_relay',
      reasonCode: 'relay_caps_required',
    });
    expect(protocol.resolveMachineRpcRelayFallbackDecision({
      policy,
      deploymentKind: 'shared_server',
      relayEnabled: true,
      caps,
    })).toEqual({
      ok: true,
      routeKind: 'server_relay',
      caps,
      policy: policy.relayFallback,
    });
  });

  it('exposes canonical daemon voice STT relay tunnel identifiers for tunnel policy consumers', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('createVoiceMediaRelayTunnelId');
    expect(protocol).toHaveProperty('isVoiceMediaRelayTunnelId');
    if ('importError' in protocol) throw protocol.importError;

    const tunnelId = protocol.createVoiceMediaRelayTunnelId({
      machineId: 'machine-1',
      requestId: 'request-1',
    });

    expect(tunnelId).toBe('voice-media:machine-1:request-1');
    expect(protocol.isVoiceMediaRelayTunnelId(tunnelId)).toBe(true);
    expect(protocol.isVoiceMediaRelayTunnelId('tun_generic')).toBe(false);
    expect(protocol.DAEMON_VOICE_AUDIO_RELAY_CAP_PROFILE_ID).toBe('machine_live_stream_relay_caps_v1');
  });

  it('rejects direct voice relay fallback rows that do not require authorization, caps, metering, and lifecycle receipts', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('validateMachineRpcRoutePolicies');
    if ('importError' in protocol) throw protocol.importError;

    const voiceRelayPolicy = {
      method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
      routeClass: 'direct_ephemeral',
      rationale: 'fixture voice relay row',
      ownerPacket: 'PMS-5',
      rpcClassification: 'internal_only',
      sharedMachineAccess: 'use',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
      relayFallback: {
        flowKind: 'daemon_voice_audio',
        defaultSharedServerMode: 'disabled',
        authorizationRequired: true,
        relayCapsRequired: true,
        meteringRequired: true,
        lifecycleReceiptRequired: true,
        capProfile: 'machine_live_stream_relay_caps_v1',
      },
    } as const;

    expect(protocol.validateMachineRpcRoutePolicies([voiceRelayPolicy]).invalidMethods).toEqual([]);
    for (const invalid of [
      { defaultSharedServerMode: 'enabled' },
      { authorizationRequired: false },
      { relayCapsRequired: false },
      { meteringRequired: false },
      { lifecycleReceiptRequired: false },
    ] as const) {
      const result = protocol.validateMachineRpcRoutePolicies([{
        // @ts-expect-error Deliberately exercise an unsupported runtime relay mode.
        ...voiceRelayPolicy, relayFallback: { ...voiceRelayPolicy.relayFallback, ...invalid },
      }]);
      expect(result.invalidMethods).toContain(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK);
    }
  });

  it('rejects daemon voice relay fallback metadata on non-voice direct methods', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('validateMachineRpcRoutePolicies');
    if ('importError' in protocol) throw protocol.importError;

    const nonVoiceRelayPolicy = {
      method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START,
      routeClass: 'direct_ephemeral',
      rationale: 'fixture non-voice direct method with daemon voice relay metadata',
      ownerPacket: 'PMS-5',
      rpcClassification: 'internal_only',
      scope: {
        accountRequired: true,
        machineRequired: true,
        serverRequired: false,
      },
      relayFallback: {
        flowKind: 'daemon_voice_audio',
        defaultSharedServerMode: 'disabled',
        authorizationRequired: true,
        relayCapsRequired: true,
        meteringRequired: true,
        lifecycleReceiptRequired: true,
        capProfile: 'machine_live_stream_relay_caps_v1',
      },
    } as const;

    const result = protocol.validateMachineRpcRoutePolicies([nonVoiceRelayPolicy]);

    expect(result.ok).toBe(false);
    expect(result.invalidMethods).toContain(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START);
  });

  it('classifies the closed server-origin Action dispatch as Runner-reachable on its own row', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)).toMatchObject({
      routeClass: 'server_required',
      serverRequiredReason: 'auth',
      ephemeralRunnerAuthority: 'externalActionDispatch',
    });
    expect(protocol.resolveEphemeralRunnerMachineRpcAuthority(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1))
      .toBe('externalActionDispatch');
    expect(resolveEphemeralRunnerMachineRpcAuthorityFromRpcSubpath(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1))
      .toBe('externalActionDispatch');
    expect(protocol.validateMachineRpcRoutePolicies().ok).toBe(true);
  });

  it('identifies session transcript RPC governance from A.12 transcript ActionSpec bindings', async () => {
    const protocol = await importRpcPolicy();
    expect(protocol).toHaveProperty('resolveMachineRpcRoutePolicy');
    if ('importError' in protocol) throw protocol.importError;

    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.SESSION_LOG_TAIL)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'session.log.tail',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.TRANSCRIPT_PAGE)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'transcript.page',
    });
    expect(protocol.resolveMachineRpcRoutePolicy(RPC_METHODS.TRANSCRIPT_IMPORT)).toMatchObject({
      routeClass: 'server_required',
      rpcClassification: 'action_spec_bound',
      actionSpecId: 'transcript.import',
    });
    // The follow lease and its release are one lifecycle: whatever route class serves
    // `transcript.follow` must also serve `transcript.unfollow`, or the lease is created on one
    // route and released on another. `transcript.unfollow` is additionally a `write`
    // (`actionSpecs.ts` `sideEffectClass`), so it is not eligible for direct routing.
    for (const [method, actionSpecId] of [
      [RPC_METHODS.TRANSCRIPT_FOLLOW, 'transcript.follow'],
      [RPC_METHODS.TRANSCRIPT_UNFOLLOW, 'transcript.unfollow'],
    ] as const) {
      expect(protocol.resolveMachineRpcRoutePolicy(method)).toMatchObject({
        routeClass: 'server_required',
        serverRequiredReason: 'ambiguous',
        rpcClassification: 'action_spec_bound',
        actionSpecId,
      });
    }
  });

  it.each(['template.instantiate', 'template.updates.apply'] as const)(
    'maps %s operation observation to ACTION_OPERATION_RPC_METHODS_V2.get only on its exact target machine',
    async (actionId) => {
      const { resolveMachineRpcExternalActionEffectV1: resolve } = await import('./routePolicyV1');
      const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'template-root', binding: {
        accountId: 'requester', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'home', machineId: 'target-machine', installationId: 'target-installation',
        actionId, requestId: 'template-op', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'target-machine' },
      } }).binding;
      const selected = { machineId: 'target-machine', installationId: 'target-installation' };
      expect(resolve(ACTION_OPERATION_RPC_METHODS_V2.get, binding, selected)).toBe(actionId);
      expect(resolve(ACTION_OPERATION_RPC_METHODS_V2.get, { ...binding, target: { kind: 'machine', machineId: 'other-machine' } }, selected)).toBe('action.operations.get');
      expect(resolve(ACTION_OPERATION_RPC_METHODS_V2.get, binding, { ...selected, machineId: 'other-machine' })).toBe('action.operations.get');
      expect(resolve(ACTION_OPERATION_RPC_METHODS_V2.get, binding, { ...selected, installationId: 'other-installation' })).toBe('action.operations.get');
      expect(resolve(ACTION_OPERATION_RPC_METHODS_V2.list, binding, selected)).toBe('action.operations.list');
    },
  );
});
