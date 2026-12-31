import * as React from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { TriageEntryRefV1, TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';

import { entryReferenceComponents } from '../../corpus/identity/components.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, isOutsideTaskSubjectV1 } from '../../internalTasks/identity.js';
import {
  projectDetailTaskLinks, readPassInternalTaskList, UNREAD_DETAIL_TASKS, type TaskLinkEntry, type TaskList,
} from '../../internalTasks/source.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { useReturnedTaskMerge } from './useReturnedTaskMerge.js';

type ReadFailure = Exclude<PluginActionResultById['tasks.internal.read'], { status: 'applied' }>;
type EditFailure = Exclude<PluginActionResultById['tasks.internal.edit'], { status: 'applied' }>;
export type IssueTaskLinkFailure =
  | ReadFailure | EditFailure
  | Readonly<{ status: 'refused'; reason: 'issueAddressMissing' | 'invalidTaskAddress' | 'taskVersionMissing' }>
  | Readonly<{ status: 'failed'; error: unknown }>;

type DetailTaskLinkEntry = TaskLinkEntry & Readonly<{ workflowSubject: TriageSourceWorkflowSubjectV1 | null }>;

export function useDetailTaskLinks({ entry = null, unavailableIssueRef, sessionPullRequest, hasLinkedSession = false, pullRequestMerged = false }: Readonly<{
  entry?: DetailTaskLinkEntry | null;
  unavailableIssueRef?: TriageEntryRefV1;
  sessionPullRequest?: Readonly<{ sessionId: string; bindingId: string; url: string }>;
  hasLinkedSession?: boolean;
  pullRequestMerged?: boolean;
}>) {
  const host = usePluginHostApi();
  const observeMerge = usePluginSurfaceVisible() && pullRequestMerged;
  const data = usePluginUiDataClientOrNull();
  const { accountScope } = useSurfaceContext();
  const accountId = accountScope?.accountId;
  const serverId = accountScope?.serverId;
  const issue = entry !== null && isOutsideTaskSubjectV1(entry.workflowSubject) ? entry : null;
  const pullRequest = entry?.workflowSubject === 'pullRequest' ? entry : null;
  const subject = issue ?? (hasLinkedSession || observeMerge ? pullRequest : null);
  const webUrl = subject?.locator.webUrl ?? sessionPullRequest?.url;
  const issueRef = issue?.entryRef ?? unavailableIssueRef;
  const pullRequestKey = sessionPullRequest !== undefined
    ? JSON.stringify([sessionPullRequest.sessionId, sessionPullRequest.bindingId, sessionPullRequest.url])
    : pullRequest === null ? null : JSON.stringify(entryReferenceComponents(pullRequest.entryRef));
  const key = subject !== null
    ? JSON.stringify([subject.workflowSubject, entryReferenceComponents(subject.entryRef), webUrl])
    : issueRef !== undefined ? JSON.stringify(entryReferenceComponents(issueRef))
    : sessionPullRequest !== undefined && observeMerge ? pullRequestKey : null;
  const readScope = React.useMemo(() => ({ host, data, key, accountId, serverId }), [host, data, key, accountId, serverId]);
  const [inventory, setInventory] = React.useState<Readonly<{
    scope: typeof readScope; pass: TaskList | null; readFailed: boolean;
  }> | null>(null);
  const reread = React.useRef<(() => void) | null>(null);
  React.useEffect(() => {
    if (key === null) return;
    const lifetime = new AbortController();
    let pending: AbortController | undefined;
    let watch: { dispose(): void } | undefined;
    const refresh = () => {
      if (lifetime.signal.aborted) return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      void readPassInternalTaskList({
        signal,
        services: { actions: { execute: (action, input, options) => host.executeAction(action, input, options) } },
      }).catch(() => null).then(pass => {
        // A failed read says so and keeps the last list: an unread link is never shown as no link.
        if (!signal.aborted) setInventory(last => ({ scope: readScope, readFailed: pass === null,
          pass: pass ?? (last?.scope === readScope ? last.pass : null) }));
      });
    };
    reread.current = refresh;
    if (data === null) refresh();
    else {
      // Establish the change observation before taking the opening snapshot.
      void data.watchAccountData({ kind: 'internalTasks' }, refresh, { signal: lifetime.signal }).then(subscription => {
        if (lifetime.signal.aborted) subscription.dispose();
        else watch = subscription;
      }).catch(() => undefined).then(() => {
        if (pending === undefined) refresh();
      });
    }
    return () => {
      reread.current = null;
      lifetime.abort();
      pending?.abort();
      watch?.dispose();
    };
  }, [data, host, key, readScope]);
  const read = inventory?.scope === readScope ? inventory : null;
  const taskPass = read?.pass ?? null;
  const links = React.useMemo(
    () => projectDetailTaskLinks(taskPass, webUrl, issueRef, unavailableIssueRef !== undefined),
    [issueRef, taskPass, unavailableIssueRef, webUrl],
  );
  const { mergeTask, ...displayLinks } = links;
  const { mergeFailure } = useReturnedTaskMerge(pullRequestKey, observeMerge && read?.readFailed !== true ? mergeTask : null, true);
  const [operation, setOperation] = React.useState<Readonly<{
    host: typeof host; key: string; busy: boolean; failure: IssueTaskLinkFailure | null;
  }> | null>(null);
  const running = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => {
    running.current?.abort();
    running.current = null;
  }, [host, key]);
  const current = operation?.host === host && operation.key === key ? operation : null;
  const write = async (address: TriageEntryRefV1, linked: boolean): Promise<void> => {
    if (key === null || issue === null || running.current !== null) return;
    const settle = (failure: IssueTaskLinkFailure | null) => setOperation({ host, key, busy: false, failure });
    const { webUrl, displayPath } = issue.locator;
    if (webUrl === undefined) { settle({ status: 'refused', reason: 'issueAddressMissing' }); return; }
    if (!isInternalTaskReferenceV1(address)) { settle({ status: 'refused', reason: 'invalidTaskAddress' }); return; }
    const owner = internalTaskOwnerAccountIdV1(address, '');
    if (owner === null) { settle({ status: 'refused', reason: 'invalidTaskAddress' }); return; }
    const task = { taskId: address.entryId, ...(owner === '' ? {} : { ownerAccountId: owner }) };
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setOperation({ host, key, busy: true, failure: null });
    let failure: IssueTaskLinkFailure | null = null;
    try {
      const read = await host.executeAction('tasks.internal.read', task, { signal });
      if (signal.aborted) return;
      if (read.status !== 'applied') { failure = read; return; }
      const { links = [], version } = read.todo;
      if (links.some(link => link.url === webUrl) === linked) return;
      if (version === undefined) { failure = { status: 'refused', reason: 'taskVersionMissing' }; return; }
      const result = await host.executeAction('tasks.internal.edit', {
        ...task, expectedVersion: version,
        fields: { links: linked ? [...links, { url: webUrl, title: displayPath }] : links.filter(link => link.url !== webUrl) },
      }, { signal });
      if (result.status !== 'applied') failure = result;
    } catch (error) {
      if (!isHostCancellation(error, signal)) failure = { status: 'failed', error };
    } finally {
      if (running.current === controller) running.current = null;
      if (!signal.aborted) settle(failure);
    }
  };
  return {
    ...displayLinks,
    ...(read?.readFailed === true && unavailableIssueRef !== undefined ? { tasks: UNREAD_DETAIL_TASKS.tasks } : {}),
    work: read?.readFailed === true ? UNREAD_DETAIL_TASKS.work : links.work,
    mergeFailure,
    /** The returned Task whose merge was asked about. */
    mergeTask,
    returns: read?.readFailed === true ? UNREAD_DETAIL_TASKS.returns : links.returns,
    issueEndings: read?.readFailed === true ? UNREAD_DETAIL_TASKS.issueEndings : links.issueEndings,
    fixBlock: read?.readFailed === true ? null : links.fixBlock,
    /** The person's Tasks have answered at least once, so an empty list means there are none. */
    known: taskPass !== null,
    readFailed: read?.readFailed ?? false,
    retryRead: () => { reread.current?.(); },
    link: (address: TriageEntryRefV1) => write(address, true),
    unlink: (address: TriageEntryRefV1) => write(address, false),
    openTask: (address: TriageEntryRefV1, signal?: AbortSignal) =>
      openTriageLinkedEntry(host, address, signal),
    busy: current?.busy ?? false,
    failure: current?.failure ?? null,
  };
}
