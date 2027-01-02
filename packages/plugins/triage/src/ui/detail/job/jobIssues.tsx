import * as React from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { sameTriageSourceIdentity } from '../../../corpus/identity/components.js';
import { selectObservationInstance } from '../../../corpus/selection/selectObservationInstance.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { TriageRowBylinePublication, usePublishedTriageDesignation } from '../../list/rowBylinePublication.js';
import { projectTriageEntryDisplay } from '../../window/entryDisplay.js';
import { reobserveTriagePostMutationRow } from '../postMutationReobservation.js';
import type { TriageJobTask } from './jobModel.js';

/** The issue fact in a job row, regardless of how the Task came to name its issue. */
export type TriageJobIssue = Readonly<{ source: TriageEntryRefV1['source']; designation?: string }>;

type IssueDetails = Readonly<{ designation?: string | null; url?: string }>;
const NO_ISSUES: ReadonlyMap<string, IssueDetails> = new Map();
const JobIssues = React.createContext<Readonly<{
  refs: ReadonlySet<string>;
  issues: ReadonlyMap<string, IssueDetails>;
}>>({ refs: new Set(), issues: NO_ISSUES });

export function useTriageJobIssueDetails(): ReadonlyMap<string, IssueDetails> {
  return React.useContext(JobIssues).issues;
}

export function useTriageJobIssue(task: TriageJobTask | undefined): TriageJobIssue | undefined {
  const ref = task?.outsideRef;
  const published = usePublishedTriageDesignation(ref);
  const issues = useTriageJobIssueDetails();
  const designation = published ?? (ref === undefined ? undefined : issues.get(triageEntryRowKey(ref))?.designation ?? undefined);
  return React.useMemo(() => ref === undefined ? undefined : {
    source: ref.source, ...(designation === undefined ? {} : { designation }),
  }, [ref, designation]);
}

type SetIssue = (key: string, issue: IssueDetails | null) => void;

function JobIssueRead({ entryRef, entryKey, setIssue }: Readonly<{
  entryRef: TriageEntryRefV1;
  entryKey: string;
  setIssue: SetIssue;
}>): null {
  const host = usePluginHostApi();
  const publication = React.useContext(TriageRowBylinePublication);
  const active = publication?.configuredSources.filter(candidate =>
    candidate.available && sameTriageSourceIdentity(candidate.source, entryRef.source)) ?? [];
  const selected = selectObservationInstance([], active.map(candidate => candidate.sourceInstanceId), null, { allowUnobserved: true });
  const source = selected.kind === 'selected' ? active.find(candidate => candidate.sourceInstanceId === selected.sourceInstanceId) : undefined;
  const sourceInstanceId = source?.sourceInstanceId;
  const sourceInstanceRowId = source?.configurationRowId;

  const readPublished = React.useEffectEvent(() => publication?.readRow(entryKey));
  const read = React.useEffectEvent((instanceId: string, signal: AbortSignal) =>
    reobserveTriagePostMutationRow(host, { entryRef }, [], instanceId, { signal, summaryOnly: true, sourceInstanceRowId }));
  const watchPublished = React.useEffectEvent((listener: () => void) => publication?.subscribeRow(entryKey, listener));
  React.useEffect(() => {
    if (sourceInstanceId === undefined) return;
    const controller = new AbortController();
    let exact: IssueDetails | null = null;
    let asked = false;
    const publish = () => {
      const row = readPublished();
      // A designation already in the list saves the exact read until the list stops holding it.
      if (row?.designation != null) {
        setIssue(entryKey, { designation: row.designation, url: row.url });
        return;
      }
      setIssue(entryKey, exact ?? (row?.url === undefined ? null : { url: row.url }));
      if (asked) return;
      asked = true;
      void read(sourceInstanceId, controller.signal).then(result => {
        if (result === null || controller.signal.aborted) return;
        const { designation } = projectTriageEntryDisplay(result);
        exact = { designation, url: result.content?.outcome.locator.webUrl };
        publish();
      });
    };
    const unwatch = watchPublished(publish);
    publish();
    return () => {
      unwatch?.();
      controller.abort();
      setIssue(entryKey, null);
    };
  }, [entryKey, host, setIssue, sourceInstanceId, sourceInstanceRowId]);
  return null;
}

/** One mounted reader per address among the given Tasks, shared by all its presentations. */
export function TriageJobIssueScope({ tasks, trackerRefs, children }: React.PropsWithChildren<{
  tasks?: readonly TriageJobTask[];
  trackerRefs?: readonly TriageEntryRefV1[];
}>): React.ReactElement {
  const parent = React.useContext(JobIssues);
  const visible = usePluginSurfaceVisible();
  const { accountScope } = useSurfaceContext();
  const refs = React.useMemo(() => {
    const distinct = new Map<string, TriageEntryRefV1>();
    for (const { outsideRef } of tasks ?? []) {
      if (outsideRef !== undefined) distinct.set(triageEntryRowKey(outsideRef), outsideRef);
    }
    for (const ref of trackerRefs ?? []) distinct.set(triageEntryRowKey(ref), ref);
    for (const key of parent.refs) distinct.delete(key);
    return distinct;
  }, [parent.refs, tasks, trackerRefs]);
  const owned = React.useMemo(() => refs.size === 0 ? parent.refs
    : new Set([...parent.refs, ...refs.keys()]), [parent.refs, refs]);
  const [issues, setIssues] = React.useState(NO_ISSUES);
  const setIssue = React.useCallback<SetIssue>((key, issue) => {
    setIssues(current => {
      const previous = current.get(key);
      if (previous?.designation === issue?.designation && previous?.url === issue?.url) return current;
      const next = new Map(current);
      if (issue === null) next.delete(key);
      else next.set(key, issue);
      return next;
    });
  }, []);
  const value = React.useMemo(() => ({
    refs: owned, issues: issues.size === 0 ? parent.issues
      : parent.issues.size === 0 ? issues : new Map([...issues, ...parent.issues]),
  }), [issues, owned, parent.issues]);
  return <JobIssues.Provider value={value}>
    {visible ? [...refs].map(([key, entryRef]) => <JobIssueRead
      key={JSON.stringify([accountScope?.serverId, accountScope?.accountId, key])}
      entryRef={entryRef} entryKey={key} setIssue={setIssue} />) : null}
    {children}
  </JobIssues.Provider>;
}
