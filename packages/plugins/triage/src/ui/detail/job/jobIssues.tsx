import * as React from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { sameTriageSourceIdentity } from '../../../corpus/identity/components.js';
import { selectObservationInstance } from '../../../corpus/selection/selectObservationInstance.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { TriageRowBylinePublication, usePublishedTriageDesignation } from '../../list/rowBylinePublication.js';
import { projectTriageEntryDisplay } from '../../window/entryDisplay.js';
import { reobserveTriagePostMutationRow } from '../postMutationReobservation.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';

/** The issue fact in a job row, regardless of how the Task came to name its issue. */
export type TriageJobIssue = Readonly<{ source: TriageEntryRefV1['source']; designation?: string }>;

const NO_DESIGNATIONS: ReadonlyMap<string, string> = new Map();
const JobIssueDesignations = React.createContext(NO_DESIGNATIONS);

export function useTriageJobIssue(task: TriageJobTask | undefined): TriageJobIssue | undefined {
  const ref = task?.outsideRef;
  const published = usePublishedTriageDesignation(ref);
  const exact = React.useContext(JobIssueDesignations);
  const designation = published ?? (ref === undefined ? undefined : exact.get(triageEntryRowKey(ref)));
  return React.useMemo(() => ref === undefined ? undefined : {
    source: ref.source, ...(designation === undefined ? {} : { designation }),
  }, [ref, designation]);
}

type SetDesignation = (key: string, designation: string | null) => void;

function JobIssueRead({ entryRef, entryKey, setDesignation }: Readonly<{
  entryRef: TriageEntryRefV1;
  entryKey: string;
  setDesignation: SetDesignation;
}>): null {
  const host = usePluginHostApi();
  const publication = React.useContext(TriageRowBylinePublication);
  const active = publication?.configuredSources.filter(candidate =>
    candidate.available && sameTriageSourceIdentity(candidate.source, entryRef.source)) ?? [];
  const selected = selectObservationInstance([], active.map(candidate => candidate.sourceInstanceId), null, { allowUnobserved: true });
  const source = selected.kind === 'selected' ? active.find(candidate => candidate.sourceInstanceId === selected.sourceInstanceId) : undefined;
  const sourceInstanceId = source?.sourceInstanceId;
  const sourceInstanceRowId = source?.configurationRowId;

  const read = React.useEffectEvent((instanceId: string, signal: AbortSignal) =>
    publication?.readRow(entryKey)?.designation != null ? null
      : reobserveTriagePostMutationRow(host, { entryRef }, [], instanceId, { signal, summaryOnly: true, sourceInstanceRowId }));
  const watchPublished = React.useEffectEvent((listener: () => void) => publication?.subscribeRow(entryKey, listener));
  React.useEffect(() => {
    if (sourceInstanceId === undefined) return;
    const controller = new AbortController();
    const startRead = () => {
      const result = read(sourceInstanceId, controller.signal);
      if (result === null) return false;
      void result.then(row => {
        if (row === null || controller.signal.aborted) return;
        const { designation } = projectTriageEntryDisplay(row);
        if (designation !== null) setDesignation(entryKey, designation);
      });
      return true;
    };
    // A designation already in the list saves the read until the list stops holding it.
    let unwatch: (() => void) | undefined;
    if (!startRead()) {
      unwatch = watchPublished(() => {
        if (!startRead()) return;
        unwatch?.();
        unwatch = undefined;
      });
    }
    return () => {
      unwatch?.();
      controller.abort();
      setDesignation(entryKey, null);
    };
  }, [entryKey, host, setDesignation, sourceInstanceId, sourceInstanceRowId]);
  return null;
}

/** One mounted reader per address in the shown job, shared by all its presentations. */
export function TriageJobIssueScope({ model, children }: React.PropsWithChildren<{ model: TriageJobModel | null }>): React.ReactElement {
  const visible = usePluginSurfaceVisible();
  const { accountScope } = useSurfaceContext();
  const pieces = model?.pieces;
  const refs = React.useMemo(() => {
    const distinct = new Map<string, TriageEntryRefV1>();
    for (const { outsideRef } of pieces ?? []) {
      if (outsideRef !== undefined) distinct.set(triageEntryRowKey(outsideRef), outsideRef);
    }
    return distinct;
  }, [pieces]);
  const [designations, setDesignations] = React.useState(NO_DESIGNATIONS);
  const setDesignation = React.useCallback<SetDesignation>((key, designation) => {
    setDesignations(current => {
      if ((current.get(key) ?? null) === designation) return current;
      const next = new Map(current);
      if (designation === null) next.delete(key);
      else next.set(key, designation);
      return next;
    });
  }, []);
  return <JobIssueDesignations.Provider value={designations}>
    {visible ? [...refs].map(([key, entryRef]) => <JobIssueRead
      key={JSON.stringify([accountScope?.serverId, accountScope?.accountId, key])}
      entryRef={entryRef} entryKey={key} setDesignation={setDesignation} />) : null}
    {children}
  </JobIssueDesignations.Provider>;
}
