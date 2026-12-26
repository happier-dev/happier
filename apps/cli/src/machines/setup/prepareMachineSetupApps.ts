import { projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { isLiveDeploymentContentRowV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveMachineSetupAppChildrenV1, type MachineSetupAppChildV1, type MachineSetupAppReviewV1,
  type MachineSetupPlanReviewV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { MachineSetupLocalPlanInputV1, MachineSetupLocalPlanResultV1 } from './prepareMachineSetupPlan';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
  DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentTemplateInstantiationReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentRuntimeContentCasV1Schema } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readMachineSetupAppIdentityV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { machineSetupSourceOriginKeyV1, type MachineSetupAcceptedAppRunV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { readDeploymentEnvironmentArtifactV1, type DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import { readMachineSetupAcceptedAppRuns, type MachineSetupAcceptedAppRunObservation } from './acceptedAppRuns';
import { prepareMachineSetupInOrder } from './prepareMachineRecipeProgram';

type AppObservation = NonNullable<MachineSetupPlanReviewV1['apps']>[number];
type AppRuntime = Pick<Parameters<typeof readMachineSetupAcceptedAppRuns>[0], 'execute' | 'isCurrent'>;
export type MachineSetupAppPreparationHost = Readonly<{
  installationId?: string;
  prepareDeploymentTemplateInstantiation?: ActionExecutorDeps['prepareDeploymentTemplateInstantiation'];
  deploymentAction?: ActionExecutorDeps['deploymentAction'];
  readArtifact?(input: Readonly<{ serverId: string; contentArtifactId: string; contentHeaderVersion: number; contentBodyVersion: number }>,
    context: ActionExecutorContext): Promise<DeploymentArtifactDocumentV1 | null>;
  readAppRuntime?(context: ActionExecutorContext): AppRuntime | null;
}>;
const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

async function observeApps(input: MachineSetupLocalPlanInputV1, plan: MachineSetupLocalPlanResultV1,
  context: ActionExecutorContext, host: MachineSetupAppPreparationHost): Promise<AppObservation[]> {
  const references = new Map<string, MachineSetupAcceptedAppRunV1[]>();
  for (const facts of Object.values(plan.sourceFacts ?? {})) for (const reference of facts.acceptedAppRuns ?? []) {
    const identity = readMachineSetupAppIdentityV1({ kind: 'app', definition: reference.intent,
      ...(reference.authoredKey === undefined ? {} : { authoredKey: reference.authoredKey }) });
    if (identity === undefined) continue;
    const existing = references.get(identity) ?? [];
    if (!existing.some(value => sameStrictJsonValue(value, reference))) existing.push(reference);
    references.set(identity, existing);
  }
  const apps = plan.sources.flatMap((source, sourceIndex) => (source.setup.items ?? []).flatMap((item, itemIndex) =>
    item.kind === 'app' ? [{ sourceIndex, itemIndex, item }] : []));
  const requests: Parameters<typeof readMachineSetupAcceptedAppRuns>[0]['apps'][number][] = [];
  const pending = apps.map(app => {
    const origin = plan.appOrigins?.find(value => value.sourceIndex === app.sourceIndex && value.itemIndex === app.itemIndex);
    const identity = readMachineSetupAppIdentityV1(app.item);
    const candidates = origin?.kind === 'retained' && identity !== undefined ? references.get(identity) ?? [] : [];
    const start = requests.length;
    const source = plan.sources[app.sourceIndex];
    const presetFacts = source?.kind === 'accountPreset'
      ? plan.sourceFacts?.[machineSetupSourceOriginKeyV1(source)]?.acceptedAppRuns : undefined;
    if (input.mode) for (const reference of candidates) requests.push({ intent: app.item.definition,
      ...(app.item.authoredKey === undefined ? {} : { authoredKey: app.item.authoredKey }), reference,
      ...(source?.kind === 'accountPreset' && presetFacts?.some(fact => sameStrictJsonValue(fact, reference))
        ? { retainedPreset: { presetId: source.presetId, presetRevision: source.presetRevision,
          contentEncryptionMode: source.contentEncryptionMode } } : {}) });
    return { app, origin, start, count: requests.length - start };
  });
  // Reuse DF's exact Run/page reader only for saved references. Ordinary reads
  // and legacy/missing references never acquire an outcome-read runtime.
  const runtime = requests.length ? host.readAppRuntime?.(context) : null;
  const outcomes: readonly MachineSetupAcceptedAppRunObservation[] = runtime
    ? await readMachineSetupAcceptedAppRuns({ homeId: input.homeId, machineId: input.machineId,
      apps: requests, localSources: plan.sources, ...runtime, ...(context.signal ? { signal: context.signal } : {}) }) : [];
  return pending.map(({ app, origin, start, count }): AppObservation => {
    const address = { sourceIndex: app.sourceIndex, itemIndex: app.itemIndex };
    if (origin?.kind === 'new') return { ...address, kind: 'new' };
    const candidates = outcomes.slice(start, start + count);
    const completed = candidates.filter(value => value.outcome.kind === 'completed');
    const selected = completed.length === 1 ? completed[0]
      : completed.length === 0 && candidates.length === 1 ? candidates[0] : undefined;
    return { ...address, kind: selected?.outcome.kind ?? 'unknown',
      ...(selected?.environmentId === undefined ? {} : { environmentId: selected.environmentId }),
      ...(selected?.retry === undefined ? {} : { retry: selected.retry }) };
  });
}

async function prepareApp(input: MachineSetupLocalPlanInputV1, plan: MachineSetupLocalPlanResultV1,
  child: MachineSetupAppChildV1, context: ActionExecutorContext, host: MachineSetupAppPreparationHost):
  Promise<MachineSetupAppReviewV1 | ActionExecuteFailure | null> {
  if (child.actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action) return null;
  const item = plan.sources[child.sourceIndex]?.setup.items?.[child.itemIndex];
  if (item?.kind !== 'app') return failure('machine_setup_app_plan_changed');
  if (child.actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1) {
    const prepareTemplate = host.prepareDeploymentTemplateInstantiation;
    if (!prepareTemplate) return failure('machine_setup_app_plan_changed');
    const selected = child.input;
    // P45 is local to this receiving target. It owns installation, catalog pin,
    // variables and capacity preparation; no routing-host preview is invented.
    const prepared = await prepareTemplate({ input: selected, context });
    if ('errorCode' in prepared) return prepared;
    if (!sameStrictJsonValue(prepared.input, selected)) return failure('machine_setup_app_plan_changed');
    return { sourceIndex: child.sourceIndex, itemIndex: child.itemIndex, actionId: child.actionId,
      review: DeploymentTemplateInstantiationReviewV1Schema.parse(prepared.preview) };
  }
  if (child.actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1 || item.definition.project.kind !== 'existing' || item.definition.definition.from !== 'compose'
    || !host.deploymentAction || !host.readArtifact) return failure('machine_setup_app_preparation_unavailable');
  const selected = child.input;
  const receipt = readDeploymentReceiptArtifactV1(selected, await host.readArtifact(selected, context));
  if (!receipt.ok) return projectDeploymentFailure(receipt.error, receipt);
  const definition = item.definition.definition;
  const intent = receipt.content.sourceIntent;
  if (intent?.kind !== 'stored' || intent.document !== definition.document
    || !sameStrictJsonValue(intent.profiles, definition.profiles) || !sameStrictJsonValue(intent.services, definition.services)
    || intent.primaryService !== definition.primaryService || !receipt.content.machines.includes(input.machineId))
    return failure('machine_setup_app_plan_changed');
  const loaded = await host.deploymentAction(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, {
    serverId: selected.serverId, environmentId: selected.environmentId,
  }, context);
  const loadedFailure = ActionExecuteFailureSchema.safeParse(loaded);
  if (loadedFailure.success) return loadedFailure.data;
  const parsed = DeploymentEnvironmentGetResultV1Schema.safeParse(loaded);
  if (!parsed.success) return failure('deployment_content_unavailable');
  if (!parsed.data.ok) return projectDeploymentFailure(parsed.data.error, parsed.data);
  const { environment, targetLinks } = parsed.data;
  const runtime = targetLinks.find(link => link.id === selected.targetLinkId);
  if (environment.projectSourceId !== item.definition.project.projectSourceId
    || environment.revision !== selected.expectedRevision || environment.runtimeTargetLinkId !== selected.targetLinkId
    || !isLiveDeploymentContentRowV1(environment) || !runtime || runtime.revision !== selected.expectedTargetLinkRevision
    || runtime.deletedAtMs !== undefined || runtime.detachedAtMs !== undefined
    || !runtime.members.some(member => member.machineId === input.machineId && member.installationId === host.installationId))
    return failure('machine_setup_app_plan_changed');
  const opened = readDeploymentEnvironmentArtifactV1(environment,
    await host.readArtifact({ ...environment, serverId: selected.serverId }, context));
  if (!opened.ok) return projectDeploymentFailure(opened.error, opened);
  const basis = receipt.content.ownServer?.approvedInputBasis;
  if (opened.title !== item.definition.name || !sameStrictJsonValue(opened.content.definition, intent)
    || !sameStrictJsonValue(opened.content.bindings, item.definition.bindings)
    || !basis || basis.environmentId !== environment.id || basis.environmentRevision !== environment.revision
    || basis.targetLinkId !== runtime.id || basis.targetLinkRevision !== runtime.revision
    || !sameStrictJsonValue(basis.sourceIntent, intent)
    || !sameStrictJsonValue(basis.members, runtime.members.map(({ machineId, installationId }) => ({ machineId, installationId }))))
    return failure('machine_setup_app_plan_changed');
  return null;
}

/** Target Plan owns app preparation and outcome projection; parent only aggregates. */
export async function prepareMachineSetupApps(input: MachineSetupLocalPlanInputV1, plan: MachineSetupLocalPlanResultV1,
  context: ActionExecutorContext, host: MachineSetupAppPreparationHost): Promise<MachineSetupLocalPlanResultV1 | ActionExecuteFailure> {
  const apps = await observeApps(input, plan, context, host);
  if (context.signal?.aborted) return failure('cancelled');
  const agentIds = new Set<string>();
  const agents = plan.sources.flatMap((source, sourceIndex) => (source.setup.items ?? []).flatMap((item, itemIndex) => {
    if (item.kind !== 'agent' || agentIds.has(item.agentId)) return [];
    agentIds.add(item.agentId);
    return [{ sourceIndex, itemIndex, agentId: item.agentId }];
  }));
  const candidates = [...apps, ...agents].sort((a, b) => a.sourceIndex - b.sourceIndex || a.itemIndex - b.itemIndex);
  const address = (value: { sourceIndex: number; itemIndex: number }) => `${value.sourceIndex}:${value.itemIndex}`;
  const positions = new Map(candidates.map((candidate, index) => [address(candidate), index]));
  const effects = new Set([...apps.filter(app => app.kind === 'new'), ...agents].map(address));
  const derived = input.mode === 'effects'
    ? deriveMachineSetupAppChildrenV1({
        homeId: input.homeId,
        machineId: input.machineId,
        desiredRevision: plan.desiredRevision,
        sources: plan.sources,
        appOrigins: plan.appOrigins,
        installationId: host.installationId,
        accountId: context.runtimeAccountId,
      }).appChildren
    : [];
  const children: MachineSetupAppChildV1[] = input.appChildren !== undefined
    ? [...input.appChildren]
    : derived;
  let prior = -1;
  for (const child of children) {
    const index = positions.get(address(child)) ?? -1;
    if (index <= prior) return failure('machine_setup_app_plan_changed');
    prior = index;
  }
  const executable = input.mode === 'effects' ? children.filter(child => effects.has(address(child))) : [];
  if (input.appChildren !== undefined && input.mode === 'effects'
    && (children.length !== executable.length || effects.size !== executable.length))
    return failure('machine_setup_app_plan_changed');
  if (input.appChildren === undefined
    && context.externalActionExecutionAuthorization?.binding.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
    && input.mode === 'effects'
    && effects.size !== executable.length) return failure('machine_setup_app_preparation_unavailable');
  if (input.appChildren !== undefined) {
    const expectedByAddress = new Map(derived.map(child => [address(child), child]));
    for (const child of executable) {
      if (child.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1) {
        // A stored-Compose child comes from deployment preparation. The
        // receipt and Environment own correspondence, not the catalog deriver.
        const item = plan.sources[child.sourceIndex]?.setup.items?.[child.itemIndex];
        if (item?.kind !== 'app' || item.definition.project.kind !== 'existing' || item.definition.definition.from !== 'compose'
          || child.input.serverId !== input.homeId || !host.installationId
          || !DeploymentRuntimeContentCasV1Schema.safeParse(child.input).success)
          return failure('machine_setup_app_plan_changed');
        continue;
      }
      const expected = expectedByAddress.get(address(child));
      if (!expected || !sameStrictJsonValue(child, expected)) return failure('machine_setup_app_plan_changed');
    }
  }
  const reviews: MachineSetupAppReviewV1[] = [];
  for await (const prepared of prepareMachineSetupInOrder(executable,
    child => prepareApp(input, plan, child, context, host), { signal: context.signal })) {
    if (prepared && 'errorCode' in prepared) return prepared;
    if (prepared) reviews.push(prepared);
  }
  if (context.signal?.aborted) return failure('cancelled');
  const preparedApps = new Set(reviews.map(app => `${app.sourceIndex}:${app.itemIndex}`));
  const preparedAgents = new Set(executable.flatMap(child => child.actionId === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action ? [child.input.agentId] : []));
  return { ...plan, ...(input.appChildren === undefined && !children.length ? {} : { appChildren: executable, appReviews: reviews }),
    support: plan.support.map(entry => {
      const item = plan.sources[entry.sourceIndex]?.setup.items?.[entry.itemIndex];
      return preparedApps.has(address(entry)) || item?.kind === 'agent' && preparedAgents.has(item.agentId)
        ? { sourceIndex: entry.sourceIndex, itemIndex: entry.itemIndex, status: 'drifted' as const } : entry;
    }),
    ...(plan.review ? { review: { ...plan.review, apps } } : {}) };
}
