import { DEPLOYMENT_PLATFORM_KEY_REFUSED } from '@happier-dev/plugin-sdk';
import {
  createDeploymentTargetVariableSyncV1, projectDeploymentTargetVariablesV1,
  type DeploymentTargetObservedVariableV1,
} from '@happier-dev/deployment-protocol/v1';
import {
  DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetVariablesReadResultV1ProtocolSchema as readOutput,
  DeploymentTargetVariablesSyncResultV1ProtocolSchema as syncOutput,
  type DeploymentTargetVariablesReadInputV1,
  type DeploymentTargetVariablesReadResultV1,
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import type {
  DeploymentTargetVariablesSyncInputV1,
  DeploymentTargetVariablesSyncResultV1,
} from '@happier-dev/plugin-sdk/deployment-targets';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
  defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { createRailwayProjectOperations, RailwayNativeError, readRailwayWorkflowStatus } from '@happier-dev/railway-api';
import { classifyRailwayFailure, projectRailwayFailure, railwayAccountAction, railwayGraphql, railwayRequest, type RailwayAccountIo } from './account.js';
import { railwayRoleInput, readRailwayCoordinates } from './coordinates.js';

type Read = DeploymentTargetVariablesReadInputV1;
type Sync = DeploymentTargetVariablesSyncInputV1;
type SyncResult = DeploymentTargetVariablesSyncResultV1;
type FailureCode = SyncResult['failures'][number]['code'];
type Coordinates = ReturnType<typeof readRailwayCoordinates>;
type Graphql = ReturnType<typeof railwayGraphql>;
type VariablesContext = RailwayAccountIo & Readonly<{
  services: Readonly<{ secrets?: Pick<PluginAccountActionContext['services']['secrets'], 'readSavedSecret'> }>;
}>;

const open = { policy: 'additive-open/drop' } as const;
const text = defineProtocolString({ minLength: 1 });
const nullableText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const variable = defineProtocolObject({
  id: text, name: text, serviceId: nullableText, isSealed: boolean, updatedAt: text,
}, open);
const environment = defineProtocolObject({
  id: text, projectId: text,
  variables: defineProtocolObject({
    edges: defineProtocolArray(defineProtocolObject({ node: variable }, open)),
    pageInfo: defineProtocolObject({ hasNextPage: boolean, endCursor: nullableText }, open),
  }, open),
}, open);

type Snapshot = Map<string, DeploymentTargetObservedVariableV1>;

/** The Railway Variable connection includes sealed keys and revision metadata without selecting values. */
async function readSnapshot(graphql: Graphql, { projectId, environmentId, serviceId }: Coordinates): Promise<Snapshot> {
  const rows: Snapshot = new Map();
  let after: string | null = null;
  for (;;) {
    const data = await graphql(
      `query($projectId: String!, $environmentId: String!, $after: String) {
        environment(id: $environmentId, projectId: $projectId) {
          id projectId
          variables(after: $after) {
            edges { node { id name serviceId isSealed updatedAt } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { projectId, environmentId, after },
    );
    const parsed = environment.safeParse(data.environment);
    if (!parsed.success || parsed.data.id !== environmentId || parsed.data.projectId !== projectId) {
      throw new RailwayNativeError('railway_invalid_response');
    }
    const { edges, pageInfo } = parsed.data.variables;
    for (const { node } of edges) {
      if (node.serviceId !== serviceId) continue;
      if (rows.has(node.name)) throw new RailwayNativeError('railway_invalid_response');
      rows.set(node.name, { key: node.name, providerId: node.id, providerRevision: node.updatedAt, secret: node.isSealed });
    }
    if (!pageInfo.hasNextPage) return rows;
    if (pageInfo.endCursor === null || pageInfo.endCursor === after) throw new RailwayNativeError('railway_invalid_response');
    after = pageInfo.endCursor;
  }
}

async function observe(graphql: Graphql, coordinates: Coordinates, context: RailwayAccountIo) {
  try {
    return await readSnapshot(graphql, coordinates);
  } catch (error) {
    return projectRailwayFailure(error, context, 'deployment.railway.variables.read');
  }
}

async function read(input: Read, context: RailwayAccountIo): Promise<DeploymentTargetVariablesReadResultV1> {
  const coordinates = readRailwayCoordinates(input);
  const snapshot = await observe(railwayGraphql(context), coordinates, context);
  return { v: 1, variables: projectDeploymentTargetVariablesV1([...snapshot.values()], input.owned) };
}

function mutationFailureCode(error: unknown, context: VariablesContext): FailureCode {
  const failure = classifyRailwayFailure(error, context, 'variables.sync', true);
  switch (failure.code) {
    case 'deployment_conflict': return 'deployment_conflict';
    case 'provider_request_failed':
    case DEPLOYMENT_PLATFORM_KEY_REFUSED: return failure.code;
    case 'deployment_unavailable': return 'provider_request_failed';
    default: return 'outcome_unknown';
  }
}

// This Action also runs inside the Home and the App, where Node's own modules aren't available.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

async function settleRemoval(graphql: Graphql, workflowId: string, signal: AbortSignal): Promise<FailureCode | undefined> {
  // Hosted variable saves have no deadline. Use Railway CLI's default workflow observation budget.
  // https://github.com/railwayapp/cli/blob/3124fb465b30efec42e96aaf9e0b66a0aba9bb93/src/controllers/workflow.rs#L28-L108
  const maxAttempts = 120;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0) await pause(1_000, signal);
    const status = await readRailwayWorkflowStatus(graphql, workflowId).catch(() => {
      signal.throwIfAborted();
      return undefined;
    });
    if (status === 'Complete') return;
    if (status === 'Error') return 'provider_request_failed';
    if (status === undefined) break;
  }
  return 'outcome_unknown';
}

async function sync(input: Sync, context: VariablesContext): Promise<SyncResult> {
  const coordinates = readRailwayCoordinates(input);
  const graphql = railwayGraphql(context);
  const planned = await createDeploymentTargetVariableSyncV1(input, context, async () => {
    const snapshot = await observe(graphql, coordinates, context);
    return { snapshot, variables: [...snapshot.values()] };
  });
  if (planned.kind === 'custody_refused') return planned.result;
  const updates = new Map(planned.set.map(({ key, value }) => [key, value]));

  async function apply(keys: readonly string[], effect: () => Promise<void | FailureCode>): Promise<{ ok: boolean; failureCode?: FailureCode }> {
    if (keys.length === 0) return { ok: false };
    try {
      const failureCode = await effect();
      return failureCode ? { ok: false, failureCode } : { ok: true };
    } catch (error) {
      return { ok: false, failureCode: mutationFailureCode(error, context) };
    }
  }

  const updatedKeys = [...updates.keys()];
  const removedKeys = planned.remove.map(row => row.key);
  const [updateOutcome, removeOutcome] = await Promise.all([
    apply(updatedKeys, () => createRailwayProjectOperations(railwayRequest(context), context.signal)
      .upsertServiceVariables({ ...coordinates, variables: Object.fromEntries(updates), skipDeploys: true })),
    apply(removedKeys, async () => {
      // Railway's VariableDeleteInput has no deploy suppression. Commit only this
      // service's key deletions using Railway's direct EnvironmentConfig patch.
      const result = await graphql(
        `mutation($environmentId: String!, $patch: EnvironmentConfig!) {
          environmentPatchCommit(environmentId: $environmentId, patch: $patch, skipDeploys: true)
        }`,
        { environmentId: coordinates.environmentId,
          patch: { services: { [coordinates.serviceId]: { variables: Object.fromEntries(removedKeys.map(key => [key, null])) } } } },
      );
      if (typeof result.environmentPatchCommit !== 'string' || !result.environmentPatchCommit) {
        throw new RailwayNativeError('railway_invalid_response');
      }
      return settleRemoval(graphql, result.environmentPatchCommit, context.signal);
    }),
  ]);
  if (updateOutcome.failureCode) for (const key of updatedKeys) planned.fail(key, updateOutcome.failureCode);
  if (removeOutcome.failureCode) for (const key of removedKeys) planned.fail(key, removeOutcome.failureCode);
  const updated = updateOutcome.ok;
  const removed = removeOutcome.ok;

  // Observe once to capture new ownership and verify removals before recording them.
  if (!updated && !removed) return planned.result();

  let settled: Snapshot | undefined;
  try { settled = await readSnapshot(graphql, coordinates); } catch {
    // Preserve the previous evidence and report the unresolved effects per key.
  }
  if (updated) for (const key of updatedKeys) {
    const row = settled?.get(key);
    if (row) {
      planned.acknowledgeSet(row);
    } else planned.fail(key, 'outcome_unknown');
  }
  if (removed) for (const { key, providerId } of planned.remove) {
    if (!settled || settled.get(key)?.providerId === providerId) planned.fail(key, 'outcome_unknown');
    else planned.acknowledgeRemove(key);
  }
  return planned.result(settled && [...settled.values()]);
}

export const variableActions = {
  'variables-read': { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.readRailwayVariableMetadata', fallback: 'Read Railway variable metadata' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: railwayRoleInput(inputs['variables.read'].jsonSchema), resultSchema: readOutput.jsonSchema,
    run: (input: JsonValue, context: RailwayAccountIo) => read(input as unknown as Read, context) },
  'variables-sync': { ...railwayAccountAction, title: { key: 'plugins.deployRailway.text.synchronizeTheReviewedRailwayVariables', fallback: 'Synchronize the reviewed Railway variables' }, dangerLevel: 'writesRemote', changesAccount: true, readOnly: false,
    confirmation: { title: { key: 'plugins.deployRailway.text.saveTheseVariablesToRailwayQuestion', fallback: 'Save these variables to Railway?' } },
    inputSchema: railwayRoleInput(inputs['variables.sync'].jsonSchema), resultSchema: syncOutput.jsonSchema,
    run: (input: JsonValue, context: VariablesContext) => sync(input as unknown as Sync, context) },
} as const;
