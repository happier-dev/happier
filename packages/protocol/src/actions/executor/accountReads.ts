import type { ActionId } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { isReadOutsideAppActionV1 } from '../agentStartActions.js';
import { hasEntries } from '../specs/accountChangingInput.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { ActionExecutorContext } from './types.js';

type ReadContext = Pick<ActionExecutorContext, 'actionCaller' | 'defaultSessionId' | 'defaultSessionMachineId' | 'defaultSessionProjectIds' | 'actionRequestAttributionV1'>;
type ReadAnswer = boolean | ((input: Readonly<Record<string, unknown>>, context: ReadContext) => boolean);

const namesNo = (...fields: readonly string[]) => (input: Readonly<Record<string, unknown>>) =>
  !fields.some(field => typeof input[field] === 'string' && input[field] !== '');
/** The Session's own Project is the one its host already holds; without it every Project is another one. */
const otherProject = (read: (input: Readonly<Record<string, unknown>>) => unknown): ReadAnswer => (input, context) => {
  const named = read(input);
  return typeof named !== 'string' || !context.defaultSessionProjectIds?.includes(named);
};
const otherWorkspace = otherProject(input => readRecord(input.workspace).refId);
const namesNoReviewSourceSession = namesNo('sourceSessionId');
const otherDiscussion: ReadAnswer = (input, context) => {
  const origin = context.actionRequestAttributionV1?.origin;
  return origin?.kind !== 'discussion' || input.discussionId !== origin.discussion.discussionId;
};
const accountPage: ReadAnswer = input => {
  const owner = readRecord(readRecord(input.surface ?? readRecord(input.ref).surface).owner).kind;
  return owner !== 'sessionBoard' && owner !== 'companion';
};

/** What Happier itself carries, the same for every Account. */
const catalogAnswers = {
  'action.spec.search': false, 'action.spec.get': false,
  'workflow.starters.list': false, 'workflow.starters.resolve': false, 'workflow.definition.import': false,
} as const satisfies Readonly<Partial<Record<ActionId, false>>>;

/**
 * Reads whose answer differs from where they are placed. An Action placed on the Account answers with the Account's
 * content and one placed on a Session or Machine answers about that one, so only these say something else.
 * `false` needs no Account content, or its owner checks the record's own Session, Discussion or place.
 */
const answers: Readonly<Partial<Record<ActionId, ReadAnswer>>> = {
  ...catalogAnswers,
  // What the Account's Skills, Agents and services can do.
  'actions.policy.get': false, 'agents.acp.backends.get': false,
  'skills.read': false, 'skills.list': false, 'skills.export': false, 'skills.updates.diff': false, 'skills.found.read': false,
  'providers.gateways.choose': false, 'providers.models.list': false, 'widgets.catalog.list': false,
  'workflow.validate': false, 'workflow.discussion.round.project': false, 'workflow.trigger.test': false,
  'media.pexels.search': false, 'media.pexels.acquire': false, 'media.pixabay.search': false, 'media.pixabay.acquire': false,
  'media.unsplash.search': false, 'media.unsplash.acquire': false,
  // The Sessions an input names are checked in `sessionListAccess.ts`.
  'session.list': false, 'session.capabilities.get': false, 'session.targets.resolve': false,
  // Space membership can add Reviews from outside the named Sessions.
  'reviews.list': input => typeof input.spaceId === 'string'
    || (namesNoReviewSourceSession(input) && (!Array.isArray(input.sourceSessionIds) || input.sourceSessionIds.length === 0)),
  // A Run handed to `workSessionId` can come from a Session this requester can't open.
  'workflow.run.list': namesNo('originSessionId', 'targetSessionId', 'underSessionId'),
  'action.operations.list': namesNo('sessionId'),
  'usage.query': input => !Array.isArray(input.queries) || !input.queries.length
    || !input.queries.every(query => hasEntries(readRecord(readRecord(query).query ?? query).session)),
  'memory.search': input => {
    const query = readRecord(input.query);
    return readRecord(query.scope).type !== 'session' || query.externalSource !== undefined;
  },
  'memory.get_window': namesNo('sessionId'),
  // The record's owner answers which Session or place it belongs to.
  'approval.request.list': false, 'approval.request.get': false, 'memory.read': false, 'review.get': false,
  'reviews.comments.list': false, 'reviews.comments.get': false, 'wait': false,
  'workflow.run.get': false, 'workflow.run.wait': false, 'workflow.run.invocations.list': false, 'workflow.run.invocations.get': false,
  'discussion.get': otherDiscussion, 'discussion.read': otherDiscussion, 'discussion.attachment.read': otherDiscussion,
  'discussion.participants.list': otherDiscussion,
  'widgets.item.list': accountPage, 'widgets.item.inputs.get': accountPage, 'widgets.item.inputs.validate': accountPage,
  'widgets.area.layout.list': accountPage,
  'projects.sessionDefaults.get': otherProject(input => readRecord(input.projectRef).projectKey),
  'projects.inspect': otherProject(input => readRecord(input.workspace).workspaceId),
  'projects.worker.preferences.get': otherWorkspace, 'projects.worker.status': otherWorkspace,
  'projects.worker.copy.inspect': otherWorkspace, 'projects.service.placement.get': otherWorkspace,
  // An Agent in a Session may see which Agents it can start there; outside one, this lists the Account's own choice.
  'agents.backends.list': (_input, context) => !context.defaultSessionId,
  // A Machine answers these with the Account's settings, sign-ins, other work or other Sessions.
  'policy.templates': true,
  'projects.readiness.read': true, 'connectedServices.pools.selection.get': true, 'usage.sources.discover': true, 'usage.sources.get': true,
  'mcp.found.list': true, 'launch_profiles.legacy.preview': true, 'secrets.sources.verify': true, 'search.settings.get': true,
  'plugins.settings.list': true, 'plugins.settings.get': true, 'plugins.settings.secret.status': true, 'plugins.logs.read': true,
  'providers.batch.status': true, 'providers.batch.results': true, 'providers.usage.refresh': true, 'providers.binding.status': true,
  'sessions.spawn.profiles.list': true, 'sessions.spawn.connected_services.list': true, 'sessions.spawn.mcp_servers.preview': true,
  'sessions.external.candidates.list': true, 'sessions.external.transcript.page': true, 'sessions.external.transcript.readAfter': true,
  'sessions.external.operation.status.get': true,
  'machines.vitals.get': true, 'machines.vitals.history.get': true, 'machines.work.summary.get': true, 'machines.runs.list': true,
  'machines.scheduled.list': true, 'machines.scheduled.watch': true, 'machines.localHistory.status.get': true,
  'machines.localHistory.due.list': true, 'machines.localHistory.sessions.list': true, 'machines.localHistory.cleanup.preview': true,
  'machines.guard.get': true, 'machines.guard.activity.list': true, 'machines.agents.list': true, 'machines.agents.signIn.status': true,
  'machines.doctor.snapshot': true, 'machines.security.inspect': true, 'machines.setup.adminAccess.inspect': true,
  'machines.processes.list': true, 'machines.terminal.list': true, 'machines.terminal.read': true, 'workflow.events.list': true, 'paths.list_recent': true,
  'bugreport.collectDiagnostics': true, 'bugreport.getLogTail': true,
};

/** Whether this Action only reads what Happier itself carries. */
export function readsOnlyCatalogV1(actionId: ActionId): boolean {
  return Object.hasOwn(catalogAnswers, actionId);
}

/**
 * Whether this read answers with content of the executing Account from outside the Session that asks.
 * Which computers it may name is decided with every other Action's, by `readActionNamedMachinesV1`.
 */
export function readsAccountContentV1(actionId: ActionId, input: unknown, context: ReadContext): boolean {
  // Saving a document as a file shows it; the portable form brings its own content.
  if (actionId === 'artifact.export') return readRecord(input).artifactId !== undefined && readsAccountContentV1('artifact.get', input, context);
  if (!isReadOutsideAppActionV1(actionId)) return false;
  const fields = readRecord(input);
  // An Environment's Project is known only to the Home.
  const answer = answers[actionId] ?? (getActionSpec(actionId).executionPlacement === 'account' || actionId.startsWith('deployments.'));
  return typeof answer === 'function' ? answer(fields, context) : answer;
}
