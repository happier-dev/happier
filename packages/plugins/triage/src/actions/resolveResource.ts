import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { buildScmHostingPullRequestWebUrl } from '@happier-dev/plugin-sdk/scm';
import type { PluginAccountStorageConsumerContext } from '@happier-dev/plugin-sdk/storage';
import { TriageConfiguredSourceConnectedAccountInstanceV1Schema, type TriageConfiguredSourceInstanceV1, type TriageEntryRefV1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { readActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { readExactConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { sameConfiguredSourceAuthority } from '../corpus/configuration/configuredSourceAuthority.js';
import { renderSourceQualifiedId, sameTriageEntryReference, sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import type { TriageAdmittedSourceV1 } from './listEntries.js';
import type { TriageResolveResourceActionInputV1, TriageResolveResourceActionResultV1 } from './resolveResourceProtocol.js';
import { readReviewSessionRepository } from './reviewSessionRepository.js';
import { disconnectedSource, disconnectedSourceError, sourceResourceReadError } from '../sourceResourceFailure.js';

type SourceResource = Extract<TriageResolveResourceActionInputV1, { resource: unknown }>['resource'];
type SourceContext = Pick<PluginInvocationContext, 'signal'> & Readonly<{
  services: Pick<PluginInvocationContext['services'], 'targetedContributions'> & Readonly<{
    actions: Pick<PluginInvocationContext['services']['actions'], 'executeAdmittedTargetedOperation'>;
  }>;
}> & PluginAccountStorageConsumerContext;

async function resolveConfiguredResource(
  source: TriageAdmittedSourceV1 | undefined,
  instance: TriageConfiguredSourceInstanceV1,
  resource: SourceResource,
  { services, signal }: SourceContext,
) {
  const operation = source?.operations.resolveResource;
  if (operation === undefined) return { kind: 'unavailable' } as const;
  const result = await services.actions.executeAdmittedTargetedOperation(operation, { v: 1, instance, resource }, { signal });
  throwIfAborted(signal);
  return result.kind === 'resolved' ? {
    kind: 'resolved' as const, sourceInstance: instance.instance,
    entryRef: { source: instance.instance.source, ...result.localRef }, locator: result.locator,
  } : result;
}

/** At Prepare dispatch, admit the approved source through the same provider repository selection as Resolve. */
export async function admitPullRequestSourceForPreparation(
  input: Readonly<{ instance: TriageConfiguredSourceInstanceV1; entryRef: TriageEntryRefV1; url: string }>,
  context: SourceContext,
) {
  const { signal, services } = context;
  if (!sameTriageSourceIdentity(input.instance.instance.source, input.entryRef.source)) throw disconnectedSourceError();
  const observation = services.targetedContributions.observeForSelf(
    TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated: () => {} },
  );
  try {
    const snapshot = await observation.readCurrent({ signal });
    const sources = indexTriageAdmittedSourcesV1(snapshot.contributions);
    const source = sources.get(renderSourceQualifiedId(input.entryRef.source));
    const operation = source?.operations.prepareReviewWorkspace;
    if (!operation) throw disconnectedSourceError();
    const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
    const record = await readExactConfiguredSourceInstanceRow(sourceInstances, input.instance, {
      signal, accountDataSources: readAccountDataSourceRecordsV1(sources),
    });
    if (!record || !sameConfiguredSourceAuthority({ ...record.value, configured: input.instance }, record.value)) {
      throw disconnectedSourceError();
    }
    const instance = record.value.configured;
    const resolved = await resolveConfiguredResource(source, instance, { kind: 'pullRequest', url: input.url }, context);
    if (resolved.kind === 'unavailable' && 'failure' in resolved && resolved.failure
        && resolved.failure.class !== 'unsupportedContract') throw sourceResourceReadError(resolved.failure);
    if (resolved.kind !== 'resolved' || !sameTriageEntryReference(resolved.entryRef, input.entryRef)) {
      throw disconnectedSourceError();
    }
    return { instance, operation, locator: resolved.locator };
  } finally {
    observation.dispose();
  }
}

async function resourceForSession(
  input: Extract<TriageResolveResourceActionInputV1, { kind: 'pullRequestForSession' }>,
  context: TriageDataActionContext,
) {
  const reference = typeof input.reference === 'string' ? input.reference.trim() : input.reference;
  const qualified = typeof reference === 'string'
    ? /^((?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}#)[\w.-]+)#([1-9]\d*)$/u.exec(reference)
    : null;
  if (typeof reference === 'string' && !qualified && !/^#?\d+$/u.test(reference)) {
    return { kind: 'pullRequest' as const, url: reference };
  }
  const number = typeof reference === 'string' ? Number(qualified?.[2] ?? reference.replace(/^#/u, '')) : reference;
  if (!Number.isSafeInteger(number) || number < 1) throw new PluginError({
    code: 'invalid_input', effectAttempted: false, message: 'Enter a positive pull request number.',
  });

  const checkout = await readReviewSessionRepository(input.sessionId, context);
  const repository = checkout?.repository;
  const explicitPath = qualified?.[1];
  const url = repository
    ? buildScmHostingPullRequestWebUrl(repository, number, explicitPath)
    : explicitPath
      ? buildScmHostingPullRequestWebUrl({ kind: 'github', deployment: 'https://github.com', repository: explicitPath }, number)
      : null;
  if (!url) throw new PluginError({
    code: 'invalid_input', effectAttempted: false,
    message: 'A pull request number needs a repository. Select a Session with the repository checkout or paste the pull request URL.',
    details: { field: 'repository', reason: 'repository_needed' },
  });
  return { kind: 'pullRequest' as const, url };
}

/** A connection that knows the pull request but may not read it says why. Not found and foreign URLs say nothing. */
function readSourceRefusal(
  declined: readonly (Error | Awaited<ReturnType<typeof resolveConfiguredResource>>)[],
): TriageSourceFailureV1 | undefined {
  for (const result of declined) {
    if (result instanceof Error || result.kind !== 'unavailable' || !('failure' in result)) continue;
    if (result.failure && result.failure.class !== 'unsupportedContract' && result.failure.class !== 'unknown') return result.failure;
  }
  return undefined;
}

/** This Account's own connections of one source: those on the preferred account, and the others in configured order. */
export function connectionsOfSource(
  rows: Awaited<ReturnType<typeof readActiveConfiguredSourceRows>>['rows'],
  source: TriageEntryRefV1['source'],
  preferredAccount: Parameters<typeof sameQualifiedConnectedAccountRef>[0] | undefined,
) {
  const preferred: TriageConfiguredSourceInstanceV1[] = [];
  const others: TriageConfiguredSourceInstanceV1[] = [];
  for (const { configured } of rows) {
    if (!sameTriageSourceIdentity(configured.instance.source, source)) continue;
    const isPreferred = preferredAccount !== undefined && 'account' in configured.binding
      && sameQualifiedConnectedAccountRef(configured.binding.account, preferredAccount);
    (isPreferred ? preferred : others).push(configured);
  }
  return { preferred, others };
}

/** One finite walk of configured connections; only the source can mint entry identity. */
export function createTriageResolveResourceActionHandler(): TriageDataActionHandler<
  TriageResolveResourceActionInputV1,
  TriageResolveResourceActionResultV1
> {
  return async (input, context) => {
    throwIfAborted(context.signal);
    const options = { signal: context.signal };
    const amongLinks = 'kind' in input && input.kind === 'conversationAmongLinks';
    const resources: readonly SourceResource[] = 'resource' in input ? [input.resource]
      : input.kind === 'conversationAmongLinks'
        ? input.links.flatMap(({ url }) => [{ kind: 'issue', url }, { kind: 'pullRequest', url }])
        : [await resourceForSession(input, context)];
    if (resources.length === 0) return disconnectedSource();
    const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
    const observation = context.services.targetedContributions.observeForSelf(
      TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated: () => {} },
    );
    try {
      const admitted = await observation.readCurrent(options);
      const sources = indexTriageAdmittedSourcesV1(admitted.contributions);
      const configured = await readActiveConfiguredSourceRows(sourceInstances, {
        ...options, accountDataSources: readAccountDataSourceRecordsV1(sources),
      });
      throwIfAborted(context.signal);
      if ('resource' in input && input.configuredOrder) {
        const { source, preferredAccount } = input.configuredOrder;
        const admittedSource = sources.get(renderSourceQualifiedId(source));
        const { preferred, others } = connectionsOfSource(configured.rows, source, preferredAccount);
        const ordered = [...preferred, ...others].filter(instance => 'account' in instance.binding)
          .map(instance => TriageConfiguredSourceConnectedAccountInstanceV1Schema.parse(instance));
        for (const instance of ordered) {
          const resolved = await resolveConfiguredResource(admittedSource, instance, input.resource, context);
          if (resolved.kind === 'resolved') return { ...resolved, configured: instance };
        }
        return disconnectedSource();
      }
      for (const resource of resources) {
        if (configured.rows.length === 0) break;
        const probeController = new AbortController();
        const abortProbes = () => probeController.abort();
        context.signal.addEventListener('abort', abortProbes, { once: true });
        try {
          const probeContext: SourceContext = { ...context, signal: probeController.signal };
          const probes = configured.rows.map(async (row) => {
            const instance = row.configured;
            const source = sources.get(renderSourceQualifiedId(instance.instance.source));
            const result = await resolveConfiguredResource(source, instance, resource, probeContext);
            if (result.kind === 'resolved') return result;
            throw result;
          });
          const resolved = await Promise.any(probes);
          throwIfAborted(context.signal);
          return resolved;
        } catch (error) {
          throwIfAborted(context.signal);
          if (!(error instanceof AggregateError)) throw error;
          if (amongLinks) continue;
          const refusal = readSourceRefusal(error.errors);
          if (refusal) throw sourceResourceReadError(refusal);
          const placementRefusal = (error.errors as unknown[]).find(
            (decline) => decline instanceof PluginError && decline.code === 'plugin_action_machine_required',
          );
          if (placementRefusal) throw placementRefusal;
        } finally {
          probeController.abort();
          context.signal.removeEventListener('abort', abortProbes);
        }
      }
      throwIfAborted(context.signal);
      if (amongLinks || 'resource' in input) return disconnectedSource();
      throw disconnectedSourceError();
    } finally {
      observation.dispose();
    }
  };
}
