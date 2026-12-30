import { TriageSourceCredentialInputsV1, TriageTaskCreationPlacesResultV1Schema, type TriageTaskCreationPlacesResultV1 } from '@happier-dev/triage-protocol/v1';
import { readGithubTriageScopeDirectory, openGithubTriageClient, resolveGithubTriageInstance } from './operations.js';
import { readIncludedGithubRepositoryKey } from './configuration.js';
import { createGithubRepositoryReader } from './repositories.js';
import { parseGithubRoutingToken } from './locator.js';
import { toTriageFailure } from './mapping/protocol.js';
import type { GithubTriageInvocationContext } from './invocation.js';
import { projectGithubRepositoryWriteAvailability } from './capabilities.js';
import { readGithubAssigneeChoices } from './detail/propertyChoices.js';
import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';

export async function listGithubCreationPlaces(raw: unknown, context: GithubTriageInvocationContext): Promise<TriageTaskCreationPlacesResultV1> {
  const input = TriageSourceCredentialInputsV1.listCreationPlaces.parse(raw);
  const resolved = resolveGithubTriageInstance(input.instance);
  if (!resolved.ok) return { kind: 'failed', failure: resolved.failure };
  const { selection } = resolved.configuration;
  const scope = input.scopeId ?? input.query ?? '';
  const route = parseGithubRoutingToken(scope);
  const scopeId = route === null ? null : readIncludedGithubRepositoryKey(resolved.configuration, scope);
  if (route === null || scopeId === null) {
    if (input.scopeId !== undefined) return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_repository_not_included' } };
    const draft = { v: 1, binding: input.instance.binding, configuration: input.instance.configuration, localInstanceKey: input.instance.localInstanceKey };
    if (selection.kind === 'selected' && input.cursor === undefined) {
      // A selected set is the whole answer: GitHub's directory would bury it under repositories a task can't go to.
      // Each repository's own facts are read once it is chosen (`childScopeId`).
      const configured = await readGithubTriageScopeDirectory({ v: 1, draft, mode: 'configured' }, context);
      if (configured.kind === 'failed') return configured;
      const name = input.query?.trim().toLowerCase() ?? '';
      const units = configured.units.filter(unit => unit.label.toLowerCase().includes(name));
      if (units.length > 0) return TriageTaskCreationPlacesResultV1Schema.parse({ kind: 'page', status: 'complete',
        places: units.map(unit => ({ id: unit.id, label: unit.label, kindId: 'issue', fields: { scopeId: unit.id }, childScopeId: unit.id, assigneeDirectoryScopeId: unit.id })) });
    }
    const result = await readGithubTriageScopeDirectory({ v: 1, draft,
      ...(input.query === undefined ? {} : { query: input.query }), ...(input.cursor === undefined ? {} : { cursor: input.cursor }) }, context);
    if (result.kind === 'failed') return result;
    const { units, selection: _selection, repositories, ...page } = result;
    const facts = new Map(repositories?.map(repository => [repository.repositoryKey, repository]));
    return TriageTaskCreationPlacesResultV1Schema.parse({ ...page,
      places: units.map(unit => ({ id: unit.id, label: unit.label, kindId: 'issue', fields: { scopeId: unit.id },
        ...(readIncludedGithubRepositoryKey(resolved.configuration, unit.id) !== null
          ? { assigneeDirectoryScopeId: unit.id, ...creationRefusal(facts.get(unit.id)) }
          : { refusal: { reason: 'github_repository_not_included', message: 'Not part of this connection' } }),
      })) });
  }
  const opened = await openGithubTriageClient(input.instance, context);
  if (!opened.ok) return { kind: 'failed', failure: opened.failure };
  const repository = await createGithubRepositoryReader({ client: opened.client, now: () => context.invokedAtMs }).read(route);
  if (repository.kind === 'unreadable') return { kind: 'failed', failure: toTriageFailure(repository.failure) };
  if (repository.repositoryKey === null) {
    return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_repository_mismatch' } };
  }
  const place = {
    id: scopeId, label: repository.repositoryKey, kindId: 'issue', fields: { scopeId },
    assigneeDirectoryScopeId: scopeId, ...creationRefusal(repository),
  };
  if (input.includeAssignees !== true || place.refusal !== undefined) {
    return TriageTaskCreationPlacesResultV1Schema.parse({ kind: 'page', status: 'complete', places: [place] });
  }
  const assignees = await readGithubAssigneeChoices({ route, repositoryId: repository.repositoryId }, opened.client);
  if (assignees.kind === 'unavailable') return { kind: 'failed', failure: assignees.failure };
  const page = { kind: 'page', status: 'complete', places: [{
    ...place, taskFieldChoices: { assigneeIds: assignees.choices.map(({ login }) => ({ id: login, label: login })) },
  }] };
  if (!isExternalActionResultWithinResponseEnvelopeLimitV1(page)) {
    return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_property_choices_response_too_large' } };
  }
  return TriageTaskCreationPlacesResultV1Schema.parse(page);
}

function creationRefusal(repository: Parameters<typeof projectGithubRepositoryWriteAvailability>[0] | undefined) {
  if (repository === undefined) return {};
  const availability = projectGithubRepositoryWriteAvailability(repository, 'issue');
  return availability.kind === 'available' ? {} : { refusal: { reason: availability.code,
    message: availability.code === 'repository_archived' ? 'This repository is archived' : 'Issues are turned off for this repository' } };
}
