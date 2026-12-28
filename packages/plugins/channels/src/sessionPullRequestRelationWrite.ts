import { isPluginError, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import { readSessionAcceptedMachineWorkspace, SessionIdSchema } from '@happier-dev/plugin-sdk/sessions';
import {
  SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1, SessionPullRequestBindingResultV1Schema,
  SessionPullRequestRelationWriteInputV1Schema, type SessionPullRequestBindingResultV1,
} from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { isChannelStateJsonRecord } from './accountLocalBindingPolicy.js';
import { readAccountSessionPullRequestRelation, readSessionPullRequestMembership } from './sessionPullRequestBindings.js';
import { readSessionPullRequestProvider } from './providerContributions.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';

type SessionActions = Pick<PluginAccountActionContext['services']['actions'], 'execute'>;
type RelationCollection = PluginAccountCollectionForDefinition<typeof CHANNEL_STATE_COLLECTION>;
type RelationRow = NonNullable<Awaited<ReturnType<RelationCollection['get']>>>;
type RelationMutation = Parameters<RelationCollection['batch']>[0][number];

export async function requireReadablePullRequestSession(sessionId: string, actions: SessionActions, signal: AbortSignal) {
  const session = await actions.execute('session.transcript.get', {
    sessionId, projection: 'externalShareableV1', limit: 1,
  }, { signal });
  if (isPluginActionApprovalRequestCreated(session) || session.sessionId !== sessionId || session.projection !== 'externalShareableV1') {
    throw new PluginError({ code: 'channels_pr_link_session_not_verified', message: 'The calling principal could not read the requested Session.' });
  }
}

export async function readPullRequestSessionCheckout(sessionId: string, actions: SessionActions, signal: AbortSignal) {
  const status = await actions.execute('session.status.get', { sessionId, includeAcceptedWorkspace: true }, { signal });
  if (isPluginActionApprovalRequestCreated(status) || !('session' in status) || status.session.id !== sessionId) return { kind: 'unavailable' as const };
  return status.acceptedWorkspace === undefined ? { kind: 'absent' as const }
    : readSessionAcceptedMachineWorkspace(status.acceptedWorkspace);
}

function conflict(): PluginError {
  return new PluginError({ code: 'channels_pr_link_conflict', message: 'The retained PR link revision changed.', retryable: true });
}

/** An explicit unlink can address the same retained relation from either host. */
export function prepareAccountSessionPullRequestUnlink(input: Readonly<{
  row: RelationRow; sessionId: string; expectedRevision: number; now: number;
}>): RelationMutation | null | undefined {
  const { row, sessionId, expectedRevision, now } = input;
  if (row.value[CHANNEL_STATE_FIELD.recordKind] !== CHANNEL_STATE_RECORD_KIND.pullRequestRelation) return undefined;
  if (!isChannelStateJsonRecord(row.value) || readAccountSessionPullRequestRelation(row).sessionId !== sessionId) {
    throw new PluginError({ code: 'channels_pr_link_binding_not_verified', message: 'The binding does not identify this Session’s retained PR link.' });
  }
  if (row.value[CHANNEL_STATE_FIELD.prBinding] === false) return null;
  if (row.revision !== expectedRevision) throw conflict();
  return { kind: 'put', expectedRevision, value: {
    ...row.value, [CHANNEL_STATE_FIELD.prBinding]: false, [CHANNEL_STATE_FIELD.updatedAt]: now,
  } };
}

export async function applyAccountSessionPullRequestUnlinks(
  collection: Pick<RelationCollection, 'batch'>, mutations: readonly RelationMutation[], signal: AbortSignal,
): Promise<void> {
  if (mutations.length && (await collection.batch(mutations, { signal })).status === 'conflict') throw conflict();
}

/** Place the finite relationship update at the Channels owner. Machine links keep their binding admission. */
export async function writeSessionPullRequestRelationForInvocation(input: JsonValue, context: PluginAccountActionContext): Promise<SessionPullRequestBindingResultV1> {
  const request = SessionPullRequestRelationWriteInputV1Schema.parse(input);
  const sessionId = SessionIdSchema.parse(request.sessionId);
  const { actions, targetedContributions } = context.services;
  const { signal } = context;
  const { contribution } = await readSessionPullRequestProvider({ targetedContributions, signal });
  if (context.caller?.kind !== 'plugin' || context.caller.pluginId !== contribution.contributor.pluginId) {
    throw new PluginError({ code: 'channels_pr_link_caller_not_verified', message: 'The admitted PR source must own this relationship update.' });
  }
  if (request.kind === 'attach') {
    const checkout = await readPullRequestSessionCheckout(sessionId, actions, signal);
    if (checkout.kind === 'machine') {
      return SessionPullRequestBindingResultV1Schema.parse(await actions.execute(
        { pluginId: context.plugin.id, localId: SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1 }, request,
        { machineId: checkout.workspace.checkout.machineId, signal },
      ));
    }
    if (checkout.kind !== 'absent') {
      throw new PluginError({ code: checkout.kind === 'workspace_managed_target_required' ? checkout.kind : 'channels_pr_link_checkout_not_verified',
        message: 'The Session checkout could not be verified for this pull request.' });
    }
    await requireReadablePullRequestSession(sessionId, actions, signal);
    const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
    const { bindings, accountRelations } = await readSessionPullRequestMembership({
      collection, sessionId, signal, includeAccountRelations: true,
    });
    const existingBinding = bindings.find(({ binding }) => binding.target.kind === 'session'
      && binding.endpoint.kind === 'githubPullRequest' && binding.endpoint.parentId === request.expectedRepositoryId
      && binding.target.pullRequestLink?.number === request.pullRequest.number);
    if (existingBinding) return { kind: 'attached', bindingId: existingBinding.binding.id };
    const existingRelation = accountRelations.find(({ relation }) => relation.repositoryId === request.expectedRepositoryId
      && relation.pullRequest.number === request.pullRequest.number);
    if (existingRelation) return { kind: 'attached', bindingId: existingRelation.row.rowId };
    const tag = await collection.identityTag({ field: CHANNEL_STATE_FIELD.id, components: [
      CHANNEL_STATE_RECORD_KIND.pullRequestRelation, contribution.contributor.pluginId, sessionId,
      request.expectedRepositoryId, String(request.pullRequest.number),
    ] }, { signal });
    const bindingId = `binding-pr-account-${tag}`;
    const current = await collection.get(bindingId, { signal });
    if (current?.value[CHANNEL_STATE_FIELD.prBinding] === true) return { kind: 'attached', bindingId };
    const now = context.invokedAtMs;
    try {
      await collection.put({
        [CHANNEL_STATE_FIELD.id]: bindingId, [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.pullRequestRelation,
        v: 1, [CHANNEL_STATE_FIELD.bindingId]: bindingId, [CHANNEL_STATE_FIELD.sessionId]: sessionId,
        [CHANNEL_STATE_FIELD.prBinding]: true, [CHANNEL_STATE_FIELD.createdAt]: now, [CHANNEL_STATE_FIELD.updatedAt]: now,
        payload: { sessionId, repositoryId: request.expectedRepositoryId, pullRequest: request.pullRequest, linkedAtMs: now },
      }, { expectedRevision: current?.revision ?? 'absent', signal });
    } catch (error) {
      if (!isPluginError(error) || error.code !== 'plugin_collection_conflict') throw error;
      const winner = await collection.get(bindingId, { signal });
      if (winner?.value[CHANNEL_STATE_FIELD.prBinding] !== true) throw conflict();
    }
    return { kind: 'attached', bindingId };
  }
  await requireReadablePullRequestSession(sessionId, actions, signal);
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const unique = new Map(request.bindings.map(operand => [operand.bindingId, operand]));
  const records = await Promise.all([...unique.values()].map(async operand => ({
    ...operand, record: await collection.get(operand.bindingId, { signal }),
  })));
  const native: Array<(typeof request.bindings)[number]> = [];
  const local: RelationMutation[] = [];
  for (const { record, bindingId, expectedRevision } of records) {
    if (!record) continue;
    const mutation = prepareAccountSessionPullRequestUnlink({ row: record, sessionId, expectedRevision, now: context.invokedAtMs });
    if (mutation === undefined) native.push({ bindingId, expectedRevision });
    else if (mutation !== null) local.push(mutation);
  }
  if (native.length) {
    const result = SessionPullRequestBindingResultV1Schema.parse(await actions.execute(
      { pluginId: context.plugin.id, localId: SESSION_PULL_REQUEST_BINDING_ACTION_ID_V1 },
      { ...request, bindings: native }, { signal },
    ));
    if (result.kind !== 'removed') return result;
  }
  await applyAccountSessionPullRequestUnlinks(collection, local, signal);
  return { kind: 'removed' };
}
