import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1, type AccountDataSourceReadOptionsV1 } from '../corpus/configuration/accountDataSources.js';
import { admitSourceFacts, triageTaskStatusCategoryV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageDataActionContext } from './dataContext.js';
import { PluginError, type PluginCancellationOptions, type JsonValue } from '@happier-dev/plugin-sdk';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import type { ScmComparisonSource } from '@happier-dev/plugin-sdk/scm';
import type {
  TriageConfiguredSourceInstanceV1,
  TriageEntryLocatorV1,
  TriageEntryRefV1,
  TriageTaskFieldChoicesV1,
  TriageTaskFieldsV1,
  TriageSourceFailureV1,
  TriageInvestigationDefaultsV1,
  TriagePullRequestReviewRevisionV1,
} from '@happier-dev/triage-protocol/v1';

import {
  qualifyEntryLocalRef,
  qualifySourceObservation,
  type CorpusQualifiedObservationV1,
  type CorpusQualificationRejectionV1,
} from '../corpus/fold/qualify.js';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { admitConfiguredEntrySourceRow, readActiveConfiguredSourceRows, readConfiguredEntrySourceRow } from '../corpus/configuration/readConfiguredSourceRows.js';
import { readExactConfiguredSourceInstanceRow } from '../corpus/configuration/administerConfiguredSourceInstance.js';
import { sameConfiguredSourceAuthority } from '../corpus/configuration/configuredSourceAuthority.js';
import { disconnectedSourceError, sourceResourceReadError, triageExactReadContentWithheldError } from '../sourceResourceFailure.js';
import { renderSourceQualifiedId } from '../corpus/identity/components.js';
import type { TriageAdmittedGetExecutorV1 } from '../composer/resolveForDispatch.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { toTriageWireObservation } from '../projection/listWindowWire.js';
import {
  indexTriageSourceAvailabilityFailuresV1,
  type TriageSourceSnapshotV1,
} from './listEntries.js';
import type {
  TriageReobserveDispatchInputV1,
  TriageReobserveDispatchResultV1,
  TriageReobserveEntryActionInputV1,
  TriageReobserveEntryActionResultV1,
} from './reobserveEntryProtocol.js';

export type TriageReobserveEntryInputV1 = Readonly<{
  entryRef: TriageEntryRefV1;
  sourceInstanceId: string;
  lastKnownLocator?: TriageEntryLocatorV1;
  includeTaskFields?: true;
  includeTaskFieldChoices?: true;
  summaryOnly?: true;
  includeComparisonSource?: true;
  comparisonHeadSha?: string;
}>;

export type TriageReobserveEntryResultV1 =
  | Readonly<{ kind: 'observed'; observation: CorpusQualifiedObservationV1; instance: TriageConfiguredSourceInstanceV1; taskEligible?: boolean; taskFields?: TriageTaskFieldsV1; taskFieldChoices?: TriageTaskFieldChoicesV1; detailData?: JsonValue; investigationDefaults?: TriageInvestigationDefaultsV1; comparisonSource?: ScmComparisonSource; comparisonRevision?: TriagePullRequestReviewRevisionV1 }>
  | Extract<TriageReobserveEntryActionResultV1, { kind: 'present_content_withheld' }>
  | Readonly<{ kind: 'unavailable'; failure?: TriageSourceFailureV1 }>
  | Readonly<{ kind: 'rejected'; reason: CorpusQualificationRejectionV1 }>;

export type TriageReobserveEntryDepsV1 = Readonly<{
  requestId?: string;
  includeTaskEligibility?: true;
  /** Exact active configured-instance storage read. */
  readConfiguredInstance(
    sourceInstanceId: string,
    options?: AccountDataSourceReadOptionsV1,
  ): Promise<TriageConfiguredSourceInstanceV1 | null>;
  readSourceSnapshot(options?: PluginCancellationOptions): Promise<TriageSourceSnapshotV1>;
  executeGet: TriageAdmittedGetExecutorV1;
  nowMs(): number;
  signal?: AbortSignal;
}>;

function sameSource(
  configured: TriageConfiguredSourceInstanceV1,
  entryRef: TriageEntryRefV1,
): boolean {
  return configured.instance.source.pluginId === entryRef.source.pluginId
    && configured.instance.source.localId === entryRef.source.localId;
}

/**
 * The target-owned exact read after a provider Action may have changed state.
 *
 * It accepts no provider Action result. The selected canonical entry and configured instance are
 * re-resolved through the target's current owners, the source's exact `get` runs once, and the
 * ordinary aggregate qualification owner rejects a mismatched or undeclared identity before the
 * observation can reach a fold.
 */
export async function reobserveTriageEntry(
  input: TriageReobserveEntryInputV1,
  deps: TriageReobserveEntryDepsV1,
): Promise<TriageReobserveEntryResultV1> {
  throwIfAborted(deps.signal);
  const invocationController = new AbortController();
  const invocationSignal = deps.signal === undefined
    ? invocationController.signal
    : AbortSignal.any([deps.signal, invocationController.signal]);
  const options: PluginCancellationOptions = {
    signal: invocationSignal,
  };
  const invocation = (async (): Promise<TriageReobserveEntryResultV1> => {
    const sourceSnapshot = await deps.readSourceSnapshot(options);
    throwIfAborted(invocationSignal);
    const sources = indexTriageAdmittedSourcesV1(sourceSnapshot.contributions);
    const configured = await deps.readConfiguredInstance(input.sourceInstanceId, {
      ...options, accountDataSources: readAccountDataSourceRecordsV1(sources),
    });
    throwIfAborted(invocationSignal);
    if (configured === null || !sameSource(configured, input.entryRef)) {
      return { kind: 'unavailable' };
    }

    const contribution = sources.get(renderSourceQualifiedId(input.entryRef.source));
    if (contribution === undefined) {
      const failure = indexTriageSourceAvailabilityFailuresV1(sourceSnapshot, deps.requestId).get(input.entryRef.source.pluginId);
      return { kind: 'unavailable', ...(failure === undefined ? {} : { failure }) };
    }

    return await readAdmittedTriageEntryV1(input, contribution, configured, deps, options);
  })();
  try {
    return await invocation;
  } finally {
    invocationController.abort();
  }
}

export async function readAdmittedTriageEntryV1(
  input: TriageReobserveEntryInputV1,
  contribution: TriageSourceSnapshotV1['contributions'][number],
  configured: TriageConfiguredSourceInstanceV1,
  deps: Pick<TriageReobserveEntryDepsV1, 'executeGet' | 'nowMs' | 'includeTaskEligibility'>,
  options: PluginCancellationOptions,
): Promise<TriageReobserveEntryResultV1> {
  const kind = contribution.descriptor.kinds.find(kind => kind.id === input.entryRef.kindId);
  const observed = await deps.executeGet(contribution.operations.get, {
    v: 1,
    instance: configured,
    localRef: {
      kindId: input.entryRef.kindId,
      collisionScope: input.entryRef.collisionScope,
      entryId: input.entryRef.entryId,
    },
    ...(input.lastKnownLocator === undefined
      ? {}
      : { lastKnownLocator: input.lastKnownLocator }),
    ...(input.includeTaskFieldChoices === true ? { includeTaskFieldChoices: true as const } : {}),
    ...(input.summaryOnly === true
      && kind?.summaryRead === true
      ? { summaryOnly: true as const } : {}),
    ...(input.comparisonHeadSha === undefined ? {} : { comparisonHeadSha: input.comparisonHeadSha }),
  }, options);
  const identity = {
    source: input.entryRef.source,
    declaredKindIds: contribution.descriptor.kinds.map((kind) => kind.id),
    requestedEntryRef: input.entryRef,
  };
  if (observed.kind === 'present_content_withheld') {
    const qualified = qualifyEntryLocalRef({ ...identity, localRef: observed.localRef });
    return qualified.status === 'qualified'
      ? { kind: observed.kind, entryRef: qualified.entryRef, reason: observed.reason }
      : { kind: 'rejected', reason: qualified.reason };
  }
  const qualified = qualifySourceObservation({
    ...identity,
    sourceInstanceId: input.sourceInstanceId,
    observedAtMs: deps.nowMs(),
    observation: observed,
  });
  return qualified.status === 'qualified'
    ? { kind: 'observed', observation: qualified.observation, instance: configured,
        ...(deps.includeTaskEligibility === true ? { taskEligible: kind?.task === true } : {}),
        ...(input.includeTaskFields === true && observed.kind === 'present' && observed.taskFields !== undefined
          ? { taskFields: observed.taskFields } : {}),
        ...(input.includeTaskFieldChoices === true && observed.kind === 'present' && observed.taskFieldChoices !== undefined
          ? { taskFieldChoices: observed.taskFieldChoices } : {}),
        ...(input.includeComparisonSource === true && observed.kind === 'present' && observed.comparisonSource !== undefined
          ? { comparisonSource: observed.comparisonSource } : {}),
        ...(observed.kind === 'present' && observed.comparisonRevision !== undefined
          ? { comparisonRevision: observed.comparisonRevision } : {}),
        ...(observed.kind === 'present' && observed.detailData !== undefined ? { detailData: observed.detailData } : {}),
        ...(observed.kind === 'present' && observed.investigationDefaults !== undefined
          ? { investigationDefaults: observed.investigationDefaults } : {}) }
    : { kind: 'rejected', reason: qualified.reason };
}

type TriageReobserveEntryContext = Pick<TriageDataActionContext, 'requestId' | 'signal'> & Readonly<{
  services: Pick<TriageDataActionContext['services'], 'actions' | 'storage' | 'targetedContributions'>;
}>;

function reobserveDeps(context: TriageReobserveEntryContext) {
  return {
    requestId: context.requestId,
    readSourceSnapshot: async (options?: PluginCancellationOptions) => {
      const observation = context.services.targetedContributions.observeForSelf(
        TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1,
        { onInvalidated: () => {} },
      );
      try {
        return await observation.readCurrent(options);
      } finally {
        observation.dispose();
      }
    },
    executeGet: (async (operation, getInput, options) => admitSourceFacts(await context.services.actions
      .executeAdmittedTargetedOperation(operation, getInput, options ?? {}))) satisfies TriageAdmittedGetExecutorV1,
    nowMs: () => Date.now(),
    ...(context.signal ? { signal: context.signal } : {}),
  };
}

export async function reobserveTriageEntryForAction(
  input: TriageReobserveEntryActionInputV1,
  context: TriageReobserveEntryContext,
  options?: Pick<TriageReobserveEntryDepsV1, 'includeTaskEligibility'>,
): Promise<TriageReobserveEntryResultV1> {
  if (input.configuredSource !== undefined
    && input.configuredSource.instance.sourceInstanceId !== input.sourceInstanceId) {
    throw new PluginError({ code: 'invalid_input', effectAttempted: false,
      message: 'The exact read must name the source instance retained by the Event starter.' });
  }
  const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
  return await reobserveTriageEntry(input, {
    ...options,
    ...reobserveDeps(context),
    readConfiguredInstance: async (_sourceInstanceId, options) => {
      if (input.configuredSource !== undefined) {
        const configured = input.configuredSource;
        const row = await readExactConfiguredSourceInstanceRow(sourceInstances, configured, options);
        if (row === null || !sameConfiguredSourceAuthority({ ...row.value, configured }, row.value)) return null;
        return admitConfiguredEntrySourceRow(row, input.entryRef.source, true)?.value.configured ?? null;
      }
      const row = await readConfiguredEntrySourceRow(sourceInstances, input, options);
      return admitConfiguredEntrySourceRow(row, input.entryRef.source, input.forSessionPullRequest)?.value.configured ?? null;
    },
  });
}

export function createTriageReobserveEntryActionHandler(): (
  input: TriageReobserveDispatchInputV1,
  context: TriageReobserveEntryContext,
) => Promise<TriageReobserveDispatchResultV1> {
  return async (input, context) => {
    if ('blockers' in input) {
      const { sourceInstances } = bindCorpusCollections(requireTriageAccountStorage(context));
      const deps = reobserveDeps(context);
      const options = context.signal ? { signal: context.signal } : undefined;
      const snapshot = await deps.readSourceSnapshot(options);
      const sources = indexTriageAdmittedSourcesV1(snapshot.contributions);
      const { rows } = await readActiveConfiguredSourceRows(sourceInstances, {
        ...options, accountDataSources: readAccountDataSourceRecordsV1(sources),
      });
      const bySource = new Map<string, TriageConfiguredSourceInstanceV1[]>();
      for (const { configured } of rows) {
        const source = renderSourceQualifiedId(configured.instance.source);
        const eligible = bySource.get(source);
        if (eligible) eligible.push(configured);
        else bySource.set(source, [configured]);
      }
      const states = await Promise.all(input.blockers.map(async entryRef => {
        const configuredInstances = bySource.get(renderSourceQualifiedId(entryRef.source)) ?? [];
        const observed = await Promise.all(configuredInstances.map(async configured => {
          try {
            const result = await reobserveTriageEntry({ entryRef, sourceInstanceId: configured.instance.sourceInstanceId, summaryOnly: true }, {
              ...deps,
              readSourceSnapshot: async () => snapshot,
              readConfiguredInstance: async () => configured,
            });
            if (result.kind !== 'observed' || result.observation.outcome.kind !== 'present') return null;
            const category = triageTaskStatusCategoryV1(result.observation.outcome.snapshot.state);
            if (category === null) return null;
            return category === 'completed' || category === 'canceled' ? 'closed' as const : 'open' as const;
          } catch {
            throwIfAborted(context.signal);
            return null;
          }
        }));
        const known = new Set(observed.filter(state => state !== null));
        return known.size === 1 ? [...known][0]! : null;
      }));
      return { kind: 'blocker_states', states };
    }
    const result = await reobserveTriageEntryForAction(input, context);
    if (result.kind === 'present_content_withheld') {
      if (input.forSessionPullRequest) throw triageExactReadContentWithheldError(result.reason);
      return result;
    }
    if (input.forSessionPullRequest) {
      const failure = result.kind === 'unavailable' ? result.failure
        : result.kind === 'observed' && result.observation.outcome.kind === 'unresolved'
          ? result.observation.outcome.failure : undefined;
      if (failure) throw sourceResourceReadError(failure);
      if (result.kind === 'unavailable') throw disconnectedSourceError();
      if (result.kind !== 'observed' || !result.comparisonSource) throw new PluginError({
        code: 'sourceUnavailable', effectAttempted: false,
        message: 'The pull request could not be read from its connected source.',
      });
    }
    if (result.kind === 'observed') {
      const { entryRef, ...observation } = result.observation;
      return { kind: 'observed', entryRef, observation: toTriageWireObservation(observation),
        ...(input.forSessionPullRequest ? { instance: result.instance } : {}),
        ...(result.taskFields === undefined ? {} : { taskFields: result.taskFields }),
        ...(result.taskFieldChoices === undefined ? {} : { taskFieldChoices: result.taskFieldChoices }),
        ...(result.investigationDefaults === undefined ? {} : { investigationDefaults: result.investigationDefaults }),
        ...(result.comparisonSource === undefined ? {} : { comparisonSource: result.comparisonSource }),
        ...(result.comparisonRevision === undefined ? {} : { comparisonRevision: result.comparisonRevision }),
        ...(result.detailData === undefined ? {} : { detailData: result.detailData }) };
    }
    return result.kind === 'unavailable'
      ? result
      : { kind: 'rejected' };
  };
}
