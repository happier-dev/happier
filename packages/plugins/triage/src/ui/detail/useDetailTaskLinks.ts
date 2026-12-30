import * as React from 'react';
import { usePluginHostApi, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { TriageEntryRefV1, TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';

import { entryReferenceComponents } from '../../corpus/identity/components.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import {
  projectDetailTaskLinks, readPassInternalTaskList, type DetailTaskReturn, type IssueLinkedTask, type IssueTaskChoice, type TaskLinkEntry, type TaskList,
} from '../../internalTasks/source.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';

type ReadFailure = Exclude<PluginActionResultById['tasks.internal.read'], { status: 'applied' }>;
type EditFailure = Exclude<PluginActionResultById['tasks.internal.edit'], { status: 'applied' }>;
export type IssueTaskLinkFailure =
  | ReadFailure | EditFailure
  | Readonly<{ status: 'refused'; reason: 'issueAddressMissing' | 'invalidTaskAddress' | 'taskVersionMissing' }>
  | Readonly<{ status: 'failed'; error: unknown }>;

const EMPTY_LINKS = {
  tasks: [] as readonly IssueLinkedTask[],
  choices: [] as readonly IssueTaskChoice[],
  returns: [] as readonly DetailTaskReturn[],
};

type DetailTaskLinkEntry = TaskLinkEntry & Readonly<{ workflowSubject: TriageSourceWorkflowSubjectV1 | null }>;

/** The detail header supplies the subject and whether a PR already has a linked Session. */
export function useDetailTaskLinks({ entry, hasLinkedSession = false }: Readonly<{
  entry: DetailTaskLinkEntry | null;
  hasLinkedSession?: boolean;
}>) {
  const host = usePluginHostApi();
  const data = usePluginUiDataClientOrNull();
  const { accountScope } = useSurfaceContext();
  const accountId = accountScope?.accountId;
  const serverId = accountScope?.serverId;
  const issue = entry?.workflowSubject === 'issue' ? entry : null;
  const subject = issue ?? (entry?.workflowSubject === 'pullRequest' && hasLinkedSession ? entry : null);
  const webUrl = subject?.locator.webUrl;
  const issueRef = issue?.entryRef;
  const key = subject === null ? null
    : JSON.stringify([subject.workflowSubject, entryReferenceComponents(subject.entryRef), webUrl]);
  const readScope = React.useMemo(() => ({ host, data, key, accountId, serverId }), [host, data, key, accountId, serverId]);
  const [inventory, setInventory] = React.useState<Readonly<{
    scope: typeof readScope; pass: TaskList | null; readFailed: boolean;
  }> | null>(null);
  const reread = React.useRef<(() => void) | null>(null);
  React.useEffect(() => {
    if (webUrl === undefined) return;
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
  }, [data, host, readScope, webUrl]);
  const read = inventory?.scope === readScope ? inventory : null;
  const taskPass = read?.pass ?? null;
  const links = React.useMemo(
    () => webUrl === undefined || taskPass === null ? EMPTY_LINKS : projectDetailTaskLinks(taskPass, webUrl, issueRef),
    [issueRef, taskPass, webUrl],
  );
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
    ...links,
    returns: read?.readFailed === true ? EMPTY_LINKS.returns : links.returns,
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
