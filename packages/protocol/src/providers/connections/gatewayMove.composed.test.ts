import { expect, it } from 'vitest';
import { CLIPROXYAPI_PROVIDER_CONTRIBUTION } from '../../../../plugins/cliproxyapi/src/provider/contribution.js';
import { createActionExecutor, type ActionExecutorContext } from '../../actions/actionExecutor.js';
import { buildApprovalExecutionOriginV1 } from '../../actions/executor/approvalOrigins.js';
import { ApprovalRequestV2Schema } from '../../approvals/approvalRequestV1.js';
import { ProviderContributionV1Schema } from '../contributions/v1.js';
import { parseProviderActionRequestV1 } from '../providerActionsV1.js';
import { createAccountProviderActionExecuteV1 } from './accountProviderActionV1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from './connectionRowsV1.js';

const contributionKey = 'happier.provider.cliproxyapi/cliproxyapi';
const connectionId = 'pc_gateway';
const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
  serverIdentityId: 'home', runtimeAccountId: 'owner' } as const;
const update = 'providers.connections.update' as const;

/** The Home row and the list of the person's computers are the boundary. */
async function gateway(options: Readonly<{ enable: boolean; machines?: readonly string[]; own?: readonly string[] }>) {
  let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  let revision = 1;
  const execute = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10 + revision,
    readCatalog: async () => ({ status: 'ready', revision, catalog }),
    readDefinitions: async () => [{ contributionKey, definition: ProviderContributionV1Schema.parse(CLIPROXYAPI_PROVIDER_CONTRIBUTION), provenance: 'first_party' }],
    writeCatalog: async next => { catalog = next.catalog; revision++; return { status: 'updated' }; },
    ...(options.own ? { isOwnMachine: machineId => options.own!.includes(machineId) } : {}) });
  expect(await execute(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution', connectionId,
    contributionKey, displayName: 'Main gateway', savedSecretId: null, enable: true, gatewayPlacement: { kind: 'machine', machineId: 'hub' },
    deployment: { kind: 'managedLocal', purposeBindingDefaults: { 'openai-upstream': { kind: 'group',
      service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' } } } }), person)).toMatchObject({ ok: true });
  const yes = catalog.accountGrants[0]!;
  // What each computer's own switch saves for this place of the gateway.
  catalog = { ...catalog, accountGrants: options.enable ? [yes] : [], machineGrants: (options.machines ?? []).map(machineId => ({ ...yes, machineId,
    endpointSetFingerprint: 'endpoint-set:v1:none' })) };
  return { execute, move: { action: 'update' as const, connectionId, expectedRevision: catalog.connections[0]!.revision, gatewayPlacement: { kind: 'sessionMachine' as const } },
    before: yes.connectionSecurityFingerprint, get catalog() { return catalog; } };
}

it.each([
  { by: 'the owner', decision: { decidingAccountId: 'owner' }, on: true },
  { by: 'another person of the Team', decision: { decidingAccountId: 'colleague' }, on: false },
  { by: 'the owner, by voice', decision: { decidingAccountId: 'owner', decidedVia: 'voice' }, on: false },
])('an Agent\'s move approved by $by leaves the gateway on: $on', async ({ decision, on }) => {
  const saved = await gateway({ enable: true });
  const agent: ActionExecutorContext = { ...person, surface: 'agent', authority: 'account_automation', actionRequestId: 'move' };
  let stored = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent' },
    requestedSurface: 'agent', summary: 'Move Main gateway', actionId: update, actionArgs: saved.move,
    decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2, ...decision },
    executionOriginV1: buildApprovalExecutionOriginV1({ actionId: update, input: saved.move, context: agent, targetSessionId: null }) });
  const executor = createActionExecutor({ providerActionExecute: saved.execute, approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true });
  const replayed = await executor.replayApprovedApprovalRequest({ artifactId: 'move', callerAuthority: 'present_user' });
  expect(stored.execution, JSON.stringify({ replayed, stored })).toMatchObject({ ok: true });
  expect(saved.catalog.connections[0]).toMatchObject({ gatewayPlacement: { kind: 'sessionMachine' } });
  const described = await saved.execute(parseProviderActionRequestV1('providers.connections.describe', {}), person);
  expect(described).toMatchObject({ ok: true, result: { connections: [{ grants: { accountState: on ? 'valid' : 'stale' } }] } });
});

it('keeps the owner\'s own computers on after their move and asks again on a friend\'s', async () => {
  const saved = await gateway({ enable: false, machines: ['own-laptop', 'friends-computer'], own: ['own-laptop'] });
  // The answer names only the computers it is still on for.
  expect(await saved.execute(parseProviderActionRequestV1(update, saved.move), person))
    .toMatchObject({ ok: true, result: { connection: { grants: { enabledMachineIds: ['own-laptop'] } } } });
  const fingerprint = (machineId: string) => saved.catalog.machineGrants.find(grant => grant.machineId === machineId)?.connectionSecurityFingerprint;
  expect(fingerprint('own-laptop')).not.toBe(saved.before);
  // The friend agreed to reach the gateway at its old place; it would now run there with the owner's sign-ins.
  expect(fingerprint('friends-computer')).toBe(saved.before);
  expect(saved.catalog.accountGrants).toEqual([]);
});
