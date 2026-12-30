import type { ActionId } from '../../actionIds.js';
import type { ActionExecuteResult, ActionExecutorContext } from '../types.js';
import { createActionExecuteFailureError } from '../../actionExecutionResult.js';
import { AgentsBackendsListOutputSchema } from '../../agentBackendInventory.js';
import { SessionStatusResultSchema } from '../../../sessions/control/contract.js';
import { buildQualifiedPluginContributionKey } from '../../../plugins/contributionIdentity.js';
import { resolveBackendTargetKeyV2 } from '../../../backends/targets/backendTargetRefV2.js';
import { RoleActionOutputSchemasV1 } from '../../../prompts/roles/roleActionsV1.js';
import { reviewReviewerIdentitiesForStartV1, reviewStepsForStartV1, type ReviewReviewerSelectionV1, type ReviewStartInput } from '../../../reviews/reviewStart.js';

/** Resolve the Review's display names once, independently of SCM capture. A Role's name leads its engine's label. */
export async function readReviewReviewerIdentitiesV1(reviewInput: ReviewStartInput, ctx: ActionExecutorContext,
  executeHostChild: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
  readEngineLabel?: (reviewerId: string) => string | undefined): Promise<ReturnType<typeof reviewReviewerIdentitiesForStartV1>> {
  const reviewers = reviewStepsForStartV1(reviewInput).flatMap(step => step.reviewers);
  const sessionKey = (session: Readonly<{ serverId: string; sessionId: string }>) => JSON.stringify([session.serverId, session.sessionId]);
  const selectedSessions = new Map(reviewers.flatMap(reviewer => reviewer.kind === 'session'
    ? [[sessionKey(reviewer.session), reviewer.session] as const] : []));
  type ReviewerCatalog = { ok: true; items: ReturnType<typeof AgentsBackendsListOutputSchema.parse>['items'] }
    | Extract<ActionExecuteResult, { ok: false }>;
  const catalogs = new Map<string, Promise<ReviewerCatalog>>();
  const catalogFor = (serverId: string, machineId?: string | null) => {
    const key = JSON.stringify([serverId, machineId ?? null]);
    const cached = catalogs.get(key);
    if (cached) return cached;
    const read = (async (): Promise<ReviewerCatalog> => {
      const listed = await executeHostChild('agents.backends.list', { ...(machineId ? { machineId } : {}) }, { ...ctx, serverId });
      return listed.ok ? { ok: true, items: AgentsBackendsListOutputSchema.parse(listed.result).items } : listed;
    })();
    catalogs.set(key, read);
    return read;
  };
  const roleIdOf = (reviewer: ReviewReviewerSelectionV1) => reviewer.kind === 'engine' ? reviewer.roleId
    : reviewer.kind === 'agent' && reviewer.choice.kind === 'role' ? reviewer.choice.roleId : undefined;
  const startedNamesRead = Promise.all(reviewers.flatMap(reviewer => reviewer.kind !== 'model' && !roleIdOf(reviewer) ? [] : [(async () => {
    if (reviewer.kind !== 'model') {
      // The Role's name is copy too. Admission refuses a Role that is gone.
      const read = await executeHostChild('roles.get', { roleId: roleIdOf(reviewer) }, ctx);
      const entry = read.ok ? RoleActionOutputSchemasV1['roles.get'].safeParse(read.result) : undefined;
      return [reviewer, entry?.success ? entry.data.role.name : undefined] as const;
    }
    const { executionTarget, agentTarget } = reviewer.launch;
    const targetKey = resolveBackendTargetKeyV2(agentTarget);
    // The catalog supplies copy only. Its availability does not decide whether to launch this reviewer.
    const catalog = await catalogFor(executionTarget.serverId, executionTarget.machineId);
    return [reviewer, catalog.ok ? catalog.items.find(item => item.targetKey === targetKey)?.label : undefined] as const;
  })()]));
  const sessionIdentitiesRead = Promise.all([...selectedSessions].map(async ([key, session]) => {
    const context = { ...ctx, serverId: session.serverId };
    const response = await executeHostChild('session.status.get', { sessionId: session.sessionId, live: false }, context);
    if (!response.ok) throw createActionExecuteFailureError(response);
    const status = SessionStatusResultSchema.parse(response.result);
    if (status.session.id !== session.sessionId) throw createActionExecuteFailureError({
      ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
    const target = status.agentTarget;
    const agentId = target ? buildQualifiedPluginContributionKey(target.identity) : undefined;
    if (status.session.title || !target) return [key, { displayName: status.session.title, agentId }] as const;
    const catalog = await catalogFor(session.serverId, status.session.machineId);
    if (!catalog.ok) throw createActionExecuteFailureError(catalog);
    const item = catalog.items.find(item => {
      const candidate = item.agentTarget?.identity ?? item.identity;
      return candidate && buildQualifiedPluginContributionKey(candidate) === agentId
        && item.agentTarget?.definitionId === target.definitionId;
    });
    return [key, { displayName: item?.label, agentId }] as const;
  }));
  const [startedNameEntries, sessionIdentityEntries] = await Promise.all([startedNamesRead, sessionIdentitiesRead]);
  const startedNames = new Map<unknown, string | undefined>(startedNameEntries);
  const sessionIdentities = new Map(sessionIdentityEntries);
  return reviewReviewerIdentitiesForStartV1(reviewInput, (reviewer, id) => startedNames.get(reviewer) ?? readEngineLabel?.(id),
    reviewer => sessionIdentities.get(sessionKey(reviewer.session)), reviewer => startedNames.get(reviewer));
}
