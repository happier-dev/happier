import { CORPUS_SOURCE_INSTANCES_COLLECTION } from '../../corpus/collections/definitions.js';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { usePluginHostApi, usePluginHostReadiness, usePluginTranslation, usePluginSurfaceActivity, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';

import {
  projectActiveConfiguredSourceRows,
  readStoredActiveConfiguredSourceRows,
} from '../../corpus/configuration/readConfiguredSourceRows.js';
import { addConfiguredSourceInstance, removeConfiguredSourceInstance } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { mintTriageOpaqueIdV1 } from '../../opaqueId.js';
import { useTriageDurableAccount, type TriageDurableAccountV1 } from '../durable/accountDurableState.js';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1, type TriageConfiguredSourceInstanceV1, type TriageSourceInstanceDraftV1 } from '@happier-dev/triage-protocol/v1';
import { readInternalTaskSourceNameV1 } from '../../internalTasks/identity.js';
import { readTargetedContributionAccountDataSourcesV1 } from '../../corpus/configuration/accountDataSources.js';
import { diagnoseTriageMountedUiActionFailure, presentTriageMountedUiActionFailure } from '../mountedActions.js';

export type TriageMountedConfiguredSourceV1 = Readonly<{
  sourceInstanceId: string;
  configurationRowId: string;
  configurationRevision?: number;
  /** Exact durable source fact used by source-owned targeted operations. */
  configured: TriageConfiguredSourceInstanceV1;
  displayLabel: string;
  displayPath?: string;
  /** Built-in Account-data targets have no connection to remove. */
  removable?: boolean;
}>;

export type TriageMountedConfiguredSourcesV1 = Readonly<{
  sources: readonly TriageMountedConfiguredSourceV1[];
  /** A complete read succeeded for this Account; an empty initial value is not absence. */
  loaded: boolean;
  busySourceInstanceId: string | null;
  notice: TriageConfiguredSourcesNoticeV1 | null;
  unavailableReason: string | null;
  /** Reads the configured sources again after an unavailable read. */
  retry(): void;
  remove(sourceInstanceId: string): Promise<boolean>;
  /** Adds what one connected account reaches. False when nothing says it was all added. */
  add(source: TriageConfiguredSourceInstanceV1['instance']['source'], declaredPurpose: string,
    drafts: readonly TriageSourceInstanceDraftV1[]): Promise<boolean>;
}>;

export type TriageConfiguredSourcesNoticeV1 = Readonly<{
  kind: 'conflict' | 'missing' | 'refused';
  message: string;
}>;

const UNAVAILABLE_REASON =
  'Happier cannot reach your account right now, so configured sources cannot be changed.';
const EMPTY_SOURCES: readonly TriageMountedConfiguredSourceV1[] = Object.freeze([]);

type StoredConfiguredSourceRows = Awaited<ReturnType<typeof readStoredActiveConfiguredSourceRows>>;

type ConfiguredSourceRead = Readonly<{
  collections: TriageDurableAccountV1['collections'];
  records: StoredConfiguredSourceRows;
  loaded: boolean;
  unavailableReason: string | null;
}>;

const EMPTY_RECORDS: StoredConfiguredSourceRows = Object.freeze([]);

type SubscribeToConfiguredSourceReads = (
  listener: (read: ReturnType<typeof readStoredActiveConfiguredSourceRows>) => void,
) => (() => void) | undefined;

/**
 * Triage's configured source rows over the mounted Account Collection.
 *
 * There is deliberately no daemon fallback: these Triage-owned rows are
 * readable and removable whenever the Account authority is reachable. Discovery
 * and source creation use each declared source operation's execution placement.
 * Failed reads retain the last accepted rows and failed writes publish no
 * speculative change or replay intent.
 */
export function useTriageConfiguredSources(
  subscribeToReads?: SubscribeToConfiguredSourceReads,
): TriageMountedConfiguredSourcesV1 {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const surface = useSurfaceContext();
  const accountDataSources = useMemo(
    () => readTargetedContributionAccountDataSourcesV1(surface.targetedContributions),
    [surface.targetedContributions],
  );
  const dataClient = usePluginUiDataClientOrNull();
  const durable = useTriageDurableAccount();
  const readiness = usePluginHostReadiness(active && durable.collections === null
    && Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon'));
  const text = usePluginTranslation();
  const [acceptedRead, setAcceptedRead] = useState<ConfiguredSourceRead | null>(null);
  const [busySourceInstanceId, setBusySourceInstanceId] = useState<string | null>(null);
  const [notice, setNotice] = useState<TriageConfiguredSourcesNoticeV1 | null>(null);
  // Never carry one Account's configured rows through a replacement Data client,
  // including the render before its new read effect commits.
  const currentRead = acceptedRead?.collections === durable.collections ? acceptedRead : null;
  const loaded = currentRead?.loaded ?? false;
  // Built-in Account-data declarations are a pure projection over the stored rows,
  // so targeted-contribution updates never re-query `source-instances`.
  const sources = useMemo<readonly TriageMountedConfiguredSourceV1[]>(() => {
    if (currentRead === null || !currentRead.loaded) return EMPTY_SOURCES;
    const result = projectActiveConfiguredSourceRows(currentRead.records, { accountDataSources });
    return Object.freeze(result.records.map((record) => Object.freeze({
      sourceInstanceId: record.value.configured.instance.sourceInstanceId,
      configurationRowId: record.rowId,
      configurationRevision: record.revision,
      configured: record.value.configured,
      displayLabel: readInternalTaskSourceNameV1(record.value.configured.instance.source, text)
        ?? record.value.configured.locator?.displayLabel ?? record.value.configured.localInstanceKey,
      removable: !result.automaticSourceInstanceIds.includes(record.value.configured.instance.sourceInstanceId),
      ...(record.value.configured.locator?.displayPath === undefined
        ? {}
        : { displayPath: record.value.configured.locator.displayPath }),
    })));
  }, [accountDataSources, currentRead, text]);
  const unavailableReason = currentRead?.unavailableReason ?? (readiness.pending || readiness.ready === false
    ? null : durable.collections === null
      ? text('plugins.triage.surface.sources.unavailable', UNAVAILABLE_REASON) : null);
  const generation = useRef(0);
  const setUnavailableReason = useCallback((reason: string) => {
    setAcceptedRead(current => ({
      collections: durable.collections,
      records: current?.collections === durable.collections ? current.records : EMPTY_RECORDS,
      loaded: current?.collections === durable.collections && current.loaded,
      unavailableReason: reason,
    }));
  }, [durable.collections]);

  const read = useCallback(async (
    signal: AbortSignal,
    options?: Readonly<{ observedRead?: ReturnType<typeof readStoredActiveConfiguredSourceRows>; pressed?: true }>,
  ): Promise<boolean> => {
    if (readiness.pending || readiness.ready === false || signal.aborted) return false;
    generation.current += 1;
    const current = generation.current;
    if (durable.collections === null) {
      setUnavailableReason(text('plugins.triage.surface.sources.unavailable', UNAVAILABLE_REASON));
      return false;
    }
    try {
      const records = await (options?.observedRead ?? readStoredActiveConfiguredSourceRows(
        durable.collections.sourceInstances, { signal },
      ));
      if (signal.aborted || generation.current !== current) return false;
      setAcceptedRead({ collections: durable.collections, records, loaded: true, unavailableReason: null });
      return true;
    } catch (error) {
      if (signal.aborted || generation.current !== current) return false;
      setUnavailableReason(text('plugins.triage.surface.sources.unavailable', UNAVAILABLE_REASON));
      if (options?.pressed) await presentTriageMountedUiActionFailure(host, error, text);
      else diagnoseTriageMountedUiActionFailure(host, error);
      return false;
    }
  }, [durable.collections, host, readiness.pending, readiness.ready, setUnavailableReason, text]);

  const readConfiguredSources = useEffectEvent(read);
  const reportWatchFailure = useEffectEvent((error: unknown) => {
    setUnavailableReason(text('plugins.triage.surface.sources.unavailable', UNAVAILABLE_REASON));
    diagnoseTriageMountedUiActionFailure(host, error);
  });
  useEffect(() => {
    if (!active || readiness.pending || readiness.ready === false) return;
    const controller = new AbortController();
    let watch: Readonly<{ dispose(): void }> | undefined;
    let deliveredFromSubscription = false;
    const unsubscribe = dataClient && subscribeToReads?.(observedRead => {
      deliveredFromSubscription = true;
      void readConfiguredSources(controller.signal, { observedRead });
    });
    if (!deliveredFromSubscription) {
      void readConfiguredSources(controller.signal);
    }
    if (dataClient && !unsubscribe) {
      void dataClient.watchAccountData({ kind: 'collection', collectionId: CORPUS_SOURCE_INSTANCES_COLLECTION.id },
        () => { void readConfiguredSources(controller.signal); }, { signal: controller.signal }).then(opened => {
          if (controller.signal.aborted) { opened.dispose(); return; }
          watch = opened;
        }).catch((error: unknown) => {
          if (controller.signal.aborted) return;
          reportWatchFailure(error);
        });
    }
    return () => { controller.abort(); unsubscribe?.(); watch?.dispose(); };
  }, [active, dataClient, durable.collections, readiness.pending, readiness.ready, readiness.revision, subscribeToReads]);

  const remove = useCallback(async (sourceInstanceId: string): Promise<boolean> => {
    if (!loaded || durable.collections === null || busySourceInstanceId !== null || unavailableReason !== null) {
      return false;
    }
    const controller = new AbortController();
    setBusySourceInstanceId(sourceInstanceId);
    setNotice(null);
    try {
      if (!await host.admitAction(TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1,
        { v: 1, kind: 'remove', sourceInstanceId }, { signal: controller.signal })) return false;
      const result = await removeConfiguredSourceInstance({
        collections: durable.collections,
        sourceInstanceId,
        signal: controller.signal,
      });
      if (result.kind === 'conflict') {
        setNotice({
          kind: 'conflict',
          message: text(
            'plugins.triage.surface.sources.conflict',
            'Your configured sources changed somewhere else, so this source was not removed. Showing the current list; try again.',
          ),
        });
        await read(controller.signal, { pressed: true });
        return false;
      }
      if (result.kind !== 'removed') {
        setNotice({
          kind: 'missing',
          message: text(
            'plugins.triage.surface.sources.missing',
            'That configured source no longer exists. Showing the current list.',
          ),
        });
        await read(controller.signal, { pressed: true });
        return false;
      }
      return await read(controller.signal, { pressed: true });
    } catch (error) {
      await presentTriageMountedUiActionFailure(host, error, text);
      if (isPluginError(error) && error.code === 'denied') {
        setNotice({ kind: 'refused', message: text('happier.plugin-ui.action.error.denied', 'This isn’t allowed here.') });
        return false;
      }
      setUnavailableReason(text('plugins.triage.surface.sources.unavailable', UNAVAILABLE_REASON));
      return false;
    } finally {
      setBusySourceInstanceId(null);
    }
  }, [busySourceInstanceId, durable.collections, host, loaded, read, setUnavailableReason, text, unavailableReason]);

  const add = useCallback<TriageMountedConfiguredSourcesV1['add']>(async (source, declaredPurpose, drafts) => {
    if (durable.collections === null) return false;
    const { signal } = new AbortController();
    try {
      for (const draft of drafts) {
        if (!await host.admitAction(TRIAGE_SOURCES_ADMINISTER_ACTION_LOCAL_ID_V1,
          { v: 1, kind: 'create', source, draft }, { signal })) return false;
        const result = await addConfiguredSourceInstance({ collections: durable.collections, source, declaredPurpose,
          draft, nowMs: Date.now(), mintSourceInstanceId: mintTriageOpaqueIdV1, signal });
        if (result.kind === 'invalidCaller' || result.kind === 'conflict') return false;
      }
      return await read(signal, { pressed: true });
    } catch (error) {
      await presentTriageMountedUiActionFailure(host, error, text);
      return false;
    }
  }, [durable.collections, host, read, text]);

  const retry = useCallback(() => {
    if (readiness.pending || readiness.ready === false) return;
    void read(new AbortController().signal, { pressed: true });
  }, [read, readiness.pending, readiness.ready]);

  return useMemo(() => Object.freeze({
    sources,
    loaded,
    busySourceInstanceId,
    notice,
    unavailableReason,
    retry,
    remove,
    add,
  }), [add, busySourceInstanceId, loaded, notice, remove, retry, sources, unavailableReason]);
}
