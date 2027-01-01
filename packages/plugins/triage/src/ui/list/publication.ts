import type { TriageListRowV1 } from '../../projection/listWindow.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { TriageListWindowChangeV1, TriageListWindowSnapshotV1 } from '../../projection/listWindowStore.js';
import { sameTriagePreviewAddressV1 } from '../../projection/listWindowPreview.js';
import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { subscribeTriageTaskWriteRows } from '../detail/taskWrite.js';
import { readTriageTaskBlockerNameV1, sameTriageTaskTransitionsV1, type TriageListItemV1 } from './sections.js';

export type TriageListItemPlannerV1 = (
  rows: readonly TriageListRowV1[], previous: readonly TriageListItemV1[], incremental?: boolean,
  projectDisplayedRow?: (row: TriageListRowV1) => TriageListRowV1,
) => readonly TriageListItemV1[];

/** The mounted list's display projection. Rows and Collection structure publish independently. */
export function createTriageListPublicationV1() {
  let snapshot: TriageListWindowSnapshotV1 | undefined;
  let planner: TriageListItemPlannerV1 | undefined;
  let items: readonly TriageListItemV1[] = [];
  let byKey = new Map<string, TriageListItemV1 | undefined>();
  let revision = 0;
  let issueWorkKeys = new Set<string>();
  let taskWrites: ReturnType<typeof subscribeTriageTaskWriteRows> | undefined;
  const settled = (row: TriageListRowV1) => taskWrites?.project(row, false) ?? row;
  const displayed = (row: TriageListRowV1) => taskWrites?.project(row, true) ?? row;
  let rowsByKey = new Map<string, TriageListRowV1>();

  function rebuild() {
    const rows = snapshot?.window?.rows ?? [];
    rowsByKey = new Map(rows.map(row => [triageEntryRowKey(row.entryRef), row]));
    items = planner?.(rows.map(settled), items, false, displayed) ?? [];
    byKey = new Map((snapshot?.window?.rows ?? []).map(row => [triageEntryRowKey(row.entryRef), undefined]));
    for (const item of items) byKey.set(item.key, item);
  }

  // The planner owns filtering, pins, and canonical ordering within a group.
  function replaceItem(row: TriageListRowV1): boolean {
    const key = triageEntryRowKey(row.entryRef);
    if (!byKey.has(key)) return false;
    const previous = byKey.get(key);
    const item = planner?.([settled(row)], previous === undefined ? [] : [previous], true, displayed).find(value => value.key === key);
    if (previous?.group !== item?.group || previous?.statusGroup !== item?.statusGroup) return true;
    byKey.set(key, item);
    return false;
  }

  return {
    subscribeTaskWrites(scope: PluginEphemeralSharedScope | null, viewerAccountId: string | undefined, notify: () => void) {
      const subscription = subscribeTriageTaskWriteRows(scope, viewerAccountId, key => {
        const row = rowsByKey.get(key);
        if (issueWorkKeys.has(key) || (row === undefined ? byKey.has(key) : replaceItem(row))) {
          rebuild();
          revision += 1;
          notify();
        }
      });
      taskWrites = subscription;
      rebuild();
      revision += 1;
      return () => { subscription.unsubscribe(); if (taskWrites === subscription) taskWrites = undefined; };
    },
    setPlanner(next: TriageListItemPlannerV1) {
      if (planner === next) return;
      planner = next;
      // The shell installs its presentation planner during render. Rebuilding
      // it is part of that render, not an external window publication: moving
      // the subscribed revision here feeds React's snapshot check back into
      // the render that replaced the planner.
      rebuild();
    },
    synchronize(next: TriageListWindowSnapshotV1, change?: TriageListWindowChangeV1) {
      if (snapshot === next) return;
      const previousWindow = snapshot?.window;
      const taskFactsChanged = snapshot?.taskProjection !== next.taskProjection;
      snapshot = next;
      const previousIssueWorkKeys = issueWorkKeys;
      if (taskFactsChanged) {
        issueWorkKeys = new Set((next.taskProjection?.entries ?? []).flatMap(entry => entry.about === undefined ? []
          : [triageEntryRowKey(entry.entryRef), triageEntryRowKey(entry.about)]));
      }
      const issueFactsChanged = taskFactsChanged && (previousIssueWorkKeys.size > 0 || issueWorkKeys.size > 0);
      if (change === undefined) {
        if (previousWindow !== next.window || issueFactsChanged) rebuild();
        revision += 1;
        return;
      }
      if (change.structureChanged || issueFactsChanged || change.changedRows.some(row => issueWorkKeys.has(triageEntryRowKey(row.entryRef)))) {
        rebuild();
        revision += 1;
        return;
      }
      let structureChanged = false;
      for (const row of change.changedRows) {
        const key = triageEntryRowKey(row.entryRef);
        const previous = byKey.get(key);
        // A retained row outside this lens cannot join the displayed Collection.
        if (!byKey.has(key)) continue;
        rowsByKey.set(key, row);
        if (replaceItem(row)) {
          rebuild();
          revision += 1;
          return;
        }
        const item = byKey.get(key);
        if (previous === undefined || item === undefined) continue;
        const previousPreview = previous.row.preview;
        const itemPreview = item.row.preview;
        structureChanged ||= !sameTriagePreviewAddressV1(previousPreview, itemPreview)
          || previousPreview?.nativeHead !== itemPreview?.nativeHead
          || (itemPreview?.nativeHead !== undefined && previousPreview?.headSha !== itemPreview.headSha)
          || previous.row.sourceInstanceId !== item.row.sourceInstanceId
          || !sameTriageTaskTransitionsV1(previous, item)
          || previous.row.detailKind !== item.row.detailKind || previous.row.detail !== item.row.detail
          || (previous.signal === null) !== (item.signal === null)
          || (previous.agent === null) !== (item.agent === null);
      }
      if (structureChanged) items = Object.freeze(items.flatMap(item => {
        const current = byKey.get(item.key);
        return current === undefined ? [] : [current];
      }));
      if (structureChanged || change.metadataChanged) revision += 1;
    },
    projectTaskRow: settled,
    getRevision: () => revision,
    getItems: () => items,
    getItem: (key: string) => byKey.get(key),
    getBlockerName: (ref: TriageListRowV1['entryRef']) => readTriageTaskBlockerNameV1(byKey.get(triageEntryRowKey(ref))),
  };
}

export type TriageListPublicationV1 = ReturnType<typeof createTriageListPublicationV1>;
