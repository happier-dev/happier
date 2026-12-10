const PREVIEW_BADGES_UTF8_DECODER = new TextDecoder();
import * as React from 'react';
import {
  applyDeploymentPreviewHeadV1,
  buildDeploymentPreviewEnvironmentQueryV1,
  isOwnServerPreviewTargetV1,
  projectDeploymentPreviewStateV1,
  selectCurrentPreviewEnvironmentsV1,
} from '@happier-dev/plugin-sdk/protocol';
import { PullRequestPreviewSection, type PluginTranslate, type PullRequestPreviewChild } from '@happier-dev/plugin-ui';
import { useLivePluginResourceProjection, type PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';

import type { TriageListPreviewAddressV1, TriageListPreviewMemberV1, TriageListRowPreviewV1 } from '../../projection/listWindowPreview.js';
import { planTriageListItemsV1 } from './sections.js';
import { TRIAGE_PR_VIEW_INVENTORY_V1 } from './viewInventory.js';

type PreviewKey = TriageListRowPreviewV1;
type Repository = PreviewKey['repository'];

export function planTriageListPreviewDemand(
  members: readonly TriageListPreviewMemberV1[],
  pinPlan: Pick<Parameters<typeof planTriageListItemsV1>[0], 'pins' | 'readRows' | 'workflowSubjectOf'>,
  filters: NonNullable<Parameters<typeof planTriageListItemsV1>[0]['lens']>['filters'],
): readonly TriageListPreviewAddressV1[] {
  const keys = members.flatMap(({ entryRef, address }) => TRIAGE_PR_VIEW_INVENTORY_V1.includesKind(entryRef) ? [address] : []);
  if (pinPlan.pins.length > 0) {
    const pins = planTriageListItemsV1({ ...pinPlan, rows: [], lens: { query: '', filters } });
    for (const { row } of pins) {
      if (row.preview !== undefined) keys.push(row.preview);
    }
  }
  return keys;
}
const repositoryKey = ({ kind, deployment, repository }: Repository) => JSON.stringify([kind, deployment, repository]);

type Query = Readonly<{ hostRead: 'deployments.environments.list'; input: ReturnType<typeof buildDeploymentPreviewEnvironmentQueryV1> }>;
const QueryContext = React.createContext<ReadonlyMap<string, Query> | null>(null);

type PreviewOperation = Extract<PullRequestPreviewChild, { kind: 'preview' }>['operation'];
type PreviewEnvironment = Parameters<typeof selectCurrentPreviewEnvironmentsV1>[0][number] & Readonly<{
  id: string;
  previewPullRequestId?: string;
}>;
type PreviewDeploymentReceipt = Parameters<typeof projectDeploymentPreviewStateV1>[0] & Readonly<{
  id: string;
  operation?: PreviewOperation;
  source?: Readonly<{ kind: 'repository'; sha: string }> | Readonly<{ kind: string; sha?: never }>;
}>;
type PreviewRuntimeTargetLink = Parameters<typeof isOwnServerPreviewTargetV1>[0] & Readonly<{
  activeDeploymentId?: string | null;
}>;
type Item = Readonly<{
  environment: PreviewEnvironment;
  currentDeployment?: PreviewDeploymentReceipt | null;
  runtimeTargetLink?: PreviewRuntimeTargetLink | null;
  liveAddress?: string | null;
}>;
type Collection = Readonly<{ items: readonly Item[] }>;
type Preview = Readonly<{
  kind: 'preview'; environmentId: string; deploymentId: string;
  operation: PreviewOperation; servingSha: string;
  state: ReturnType<typeof projectDeploymentPreviewStateV1>; targetUrl: string | null;
}>;
const previews: PluginUiResourceProjection<ReadonlyMap<string, readonly Preview[]>> = {
  decode(content) {
    const { items } = JSON.parse(PREVIEW_BADGES_UTF8_DECODER.decode(content.bytes)) as Collection;
    const byPullRequest = new Map<string, Item[]>();
    for (const item of items) {
      const id = item.environment.previewPullRequestId;
      if (id === undefined) continue;
      const children = byPullRequest.get(id);
      if (children) children.push(item);
      else byPullRequest.set(id, [item]);
    }
    const result = new Map<string, readonly Preview[]>();
    for (const [id, children] of byPullRequest) {
      const byEnvironment = new Map(children.map(item => [item.environment.id, item]));
      result.set(id, selectCurrentPreviewEnvironmentsV1(children.map(item => item.environment)).flatMap(environment => {
        const item = byEnvironment.get(environment.id)!;
        const { currentDeployment: receipt, runtimeTargetLink: link } = item;
        if (!link || !isOwnServerPreviewTargetV1(link) || receipt?.source?.kind !== 'repository' || typeof receipt.source.sha !== 'string') return [];
        const targetUrl = receipt.id === link.activeDeploymentId ? item.liveAddress ?? null : null;
        return [{
          kind: 'preview', environmentId: environment.id, deploymentId: receipt.id,
          operation: receipt.operation, servingSha: receipt.source.sha,
          state: projectDeploymentPreviewStateV1(receipt, targetUrl), targetUrl,
        }];
      }));
    }
    return result;
  },
};

/** Borrow the exact query for the whole page, including virtualized rows. */
function PreviewRepositoryDemand({ query }: Readonly<{ query: Query }>) {
  useLivePluginResourceProjection(query, previews, () => undefined);
  return null;
}

export function TriageListPreviewBadges({ demand, serverId, children }: React.PropsWithChildren<Readonly<{
  demand: readonly TriageListPreviewAddressV1[];
  serverId: string | null;
}>>) {
  const previousRef = React.useRef<Readonly<{
    serverId: string;
    idsByRepo: ReadonlyMap<string, ReadonlySet<string>>;
    queries: ReadonlyMap<string, Query>;
  }> | null>(null);
  const queries = React.useMemo(() => {
    if (serverId === null) {
      previousRef.current = null;
      return null;
    }
    const repositories = new Map<string, { repository: Repository; ids: Set<string> }>();
    for (const preview of demand) {
      const key = repositoryKey(preview.repository);
      const group = repositories.get(key);
      if (group) group.ids.add(preview.key);
      else repositories.set(key, { repository: preview.repository, ids: new Set([preview.key]) });
    }
    const previous = previousRef.current;
    const matchesPrevious = (key: string, ids: ReadonlySet<string>): boolean => {
      if (previous === null || previous.serverId !== serverId) return false;
      const prevIds = previous.idsByRepo.get(key);
      if (prevIds === undefined || prevIds.size !== ids.size) return false;
      for (const id of ids) {
        if (!prevIds.has(id)) return false;
      }
      return true;
    };
    if (previous !== null && previous.serverId === serverId && previous.queries.size === repositories.size) {
      let allCovered = true;
      for (const [key, { ids }] of repositories) {
        if (!matchesPrevious(key, ids)) {
          allCovered = false;
          break;
        }
      }
      if (allCovered) return previous.queries;
    }
    const entries = [...repositories].sort((left, right) => left[0].localeCompare(right[0]));
    const idsByRepo = new Map<string, ReadonlySet<string>>();
    const next = new Map<string, Query>();
    for (const [key, { repository, ids }] of entries) {
      if (matchesPrevious(key, ids)) {
        idsByRepo.set(key, previous!.idsByRepo.get(key)!);
        next.set(key, previous!.queries.get(key)!);
      } else {
        const sortedIds = [...ids].sort();
        idsByRepo.set(key, ids);
        next.set(key, {
          hostRead: 'deployments.environments.list',
          input: buildDeploymentPreviewEnvironmentQueryV1(serverId, repository, sortedIds),
        });
      }
    }
    previousRef.current = { serverId, idsByRepo, queries: next };
    return next;
  }, [demand, serverId]);
  return (
    <QueryContext.Provider value={queries}>
      {queries === null ? null : [...queries].map(([key, query]) => <PreviewRepositoryDemand key={key} query={query} />)}
      {children}
    </QueryContext.Provider>
  );
}

const TriagePreviewStatus = React.memo(function TriagePreviewStatus({ query, preview, text }: Readonly<{ query: Query; preview: PreviewKey; text: PluginTranslate }>) {
  const select = React.useCallback(
    (snapshot: Readonly<{ error?: unknown; value?: ReadonlyMap<string, readonly Preview[]> }>) =>
      snapshot.error === undefined ? snapshot.value?.get(preview.key) : undefined,
    [preview.key],
  );
  const { value } = useLivePluginResourceProjection(query, previews, select);
  const previewText = React.useCallback<PluginTranslate>((key, fallback, params) => text(`plugins.triage.${key}`, fallback, params), [text]);
  return value === undefined || value.length === 0 ? null : (
    <PullRequestPreviewSection presentation="badge" closed={false} serverId={query.input.serverId} retry={() => {}} text={previewText}
      result={{ kind: 'preview', headSha: preview.headSha, previews: value.map(child => ({
        ...child, ...applyDeploymentPreviewHeadV1(child, preview.headSha),
      })) }} />
  );
});

export const TriageListPreviewBadge = React.memo(function TriageListPreviewBadge({ preview, text }: Readonly<{ preview: PreviewKey; text: PluginTranslate }>) {
  const query = React.useContext(QueryContext)?.get(repositoryKey(preview.repository));
  return query === undefined ? null : <TriagePreviewStatus key={preview.key} query={query} preview={preview} text={text} />;
});
