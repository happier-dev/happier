const PREVIEW_BADGES_UTF8_DECODER = new TextDecoder();
import * as React from 'react';
import {
  applyDeploymentPreviewHeadV1,
  buildDeploymentPreviewEnvironmentQueryV1,
  isOwnServerPreviewTargetV1,
  projectDeploymentPreviewStateV1,
  selectCurrentPreviewEnvironmentsV1,
} from '@happier-dev/plugin-sdk/protocol';
import type { DeploymentTargetFindPreviewMatchV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostReadReference } from '@happier-dev/plugin-sdk/ui';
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

type Query = Extract<PluginUiHostReadReference, { hostRead: 'deployments.environments.list' }>;
type NativeRef = NonNullable<NonNullable<Query['input']['findPreview']>['pullRequests']>[number];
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
type Collection = Readonly<{
  items: readonly Item[];
  nativePreviews?: Extract<PluginActionResultById['deployments.environments.list'], { ok: true }>['nativePreviews'];
}>;
type ProviderPreview = Extract<DeploymentTargetFindPreviewMatchV1, { kind: 'matched' }>;
type Preview = Readonly<{
  kind: 'preview'; environmentId: string; deploymentId: string;
  operation: PreviewOperation; servingSha: string;
  state: ReturnType<typeof projectDeploymentPreviewStateV1>; targetUrl: string | null;
}>;
type BadgeRows = Readonly<{ previews?: readonly Preview[]; providerPreviews?: readonly ProviderPreview[] }>;
const previews: PluginUiResourceProjection<ReadonlyMap<string, BadgeRows>> = {
  decode(content) {
    const { items, nativePreviews } = JSON.parse(PREVIEW_BADGES_UTF8_DECODER.decode(content.bytes)) as Collection;
    const byPullRequest = new Map<string, Item[]>();
    for (const item of items) {
      const id = item.environment.previewPullRequestId;
      if (id === undefined) continue;
      const children = byPullRequest.get(id);
      if (children) children.push(item);
      else byPullRequest.set(id, [item]);
    }
    const result = new Map<string, BadgeRows>();
    for (const [id, children] of byPullRequest) {
      const byEnvironment = new Map(children.map(item => [item.environment.id, item]));
      result.set(id, { previews: selectCurrentPreviewEnvironmentsV1(children.map(item => item.environment)).flatMap(environment => {
        const item = byEnvironment.get(environment.id)!;
        const { currentDeployment: receipt, runtimeTargetLink: link } = item;
        if (!link || !isOwnServerPreviewTargetV1(link) || receipt?.source?.kind !== 'repository' || typeof receipt.source.sha !== 'string') return [];
        const targetUrl = receipt.id === link.activeDeploymentId ? item.liveAddress ?? null : null;
        return [{
          kind: 'preview', environmentId: environment.id, deploymentId: receipt.id,
          operation: receipt.operation, servingSha: receipt.source.sha,
          state: projectDeploymentPreviewStateV1(receipt, targetUrl), targetUrl,
        }];
      }) });
    }
    const matchesByPullRequest = new Map<string, ProviderPreview[]>();
    for (const link of nativePreviews ?? []) {
      if (!('result' in link) || link.result.kind !== 'batch') continue;
      for (const { key, result: match } of link.result.results) {
        if (match.kind !== 'matched') continue;
        const matches = matchesByPullRequest.get(key);
        if (matches) matches.push(match);
        else matchesByPullRequest.set(key, [match]);
      }
    }
    for (const [key, providerPreviews] of matchesByPullRequest) {
      result.set(key, { ...result.get(key), providerPreviews });
    }
    return result;
  },
};

/** Borrow the exact query for the whole page, including virtualized rows. */
function PreviewRepositoryDemand({ query }: Readonly<{ query: Query }>) {
  useLivePluginResourceProjection(query, previews, () => undefined);
  return null;
}

export function TriageListPreviewBadges({ demand, visibleItems, serverId, children }: React.PropsWithChildren<Readonly<{
  demand: readonly TriageListPreviewAddressV1[];
  visibleItems?: readonly Readonly<{ row: { preview?: PreviewKey } }>[];
  serverId: string | null;
}>>) {
  const previousRef = React.useRef<Readonly<{
    serverId: string;
    idsByRepo: ReadonlyMap<string, ReadonlySet<string>>;
    refsByRepo: ReadonlyMap<string, string>;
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
    const nativeRefs = new Map<string, Map<string, NativeRef>>();
    for (const { row: { preview } } of visibleItems ?? []) {
      if (preview?.nativeHead === undefined) continue;
      const repository = repositoryKey(preview.repository);
      if (!repositories.get(repository)?.ids.has(preview.key)) continue;
      const ref = { ...preview.nativeHead, key: preview.key, headSha: preview.headSha };
      const refs = nativeRefs.get(repository);
      if (refs) refs.set(ref.key, ref);
      else nativeRefs.set(repository, new Map([[ref.key, ref]]));
    }
    const refsByRepo = new Map<string, string>();
    const pullRequestsByRepo = new Map<string, NativeRef[]>();
    for (const [key, refs] of nativeRefs) {
      const pullRequests = [...refs.values()].sort((left, right) => left.key.localeCompare(right.key));
      pullRequestsByRepo.set(key, pullRequests);
      refsByRepo.set(key, JSON.stringify(pullRequests));
    }
    const previous = previousRef.current;
    const matchesPrevious = (key: string, ids: ReadonlySet<string>): boolean => {
      if (previous === null || previous.serverId !== serverId || previous.refsByRepo.get(key) !== refsByRepo.get(key)) return false;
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
        const pullRequests = pullRequestsByRepo.get(key);
        next.set(key, {
          hostRead: 'deployments.environments.list',
          input: { ...buildDeploymentPreviewEnvironmentQueryV1(serverId, repository, sortedIds),
            ...(pullRequests === undefined ? {} : { projection: 'findPreview', findPreview: { pullRequests } }) },
        });
      }
    }
    previousRef.current = { serverId, idsByRepo, refsByRepo, queries: next };
    return next;
  }, [demand, serverId, visibleItems]);
  return (
    <QueryContext.Provider value={queries}>
      {queries === null ? null : [...queries].map(([key, query]) => <PreviewRepositoryDemand key={key} query={query} />)}
      {children}
    </QueryContext.Provider>
  );
}

const TriagePreviewStatus = React.memo(function TriagePreviewStatus({ query, preview, text }: Readonly<{ query: Query; preview: PreviewKey; text: PluginTranslate }>) {
  const select = React.useCallback(
    (snapshot: Readonly<{ error?: unknown; value?: ReadonlyMap<string, BadgeRows> }>) =>
      snapshot.error === undefined ? snapshot.value?.get(preview.key) : undefined,
    [preview.key],
  );
  const { value } = useLivePluginResourceProjection(query, previews, select);
  const previewText = React.useCallback<PluginTranslate>((key, fallback, params) => text(`plugins.triage.${key}`, fallback, params), [text]);
  return value === undefined ? null : (
    <PullRequestPreviewSection presentation="badge" closed={false} serverId={query.input.serverId} retry={() => {}} text={previewText}
      result={{ kind: 'preview', headSha: preview.headSha, providerPreviews: value.providerPreviews,
        previews: value.previews?.map(child => ({ ...child, ...applyDeploymentPreviewHeadV1(child, preview.headSha) })) ?? [] }} />
  );
});

export const TriageListPreviewBadge = React.memo(function TriageListPreviewBadge({ preview, text }: Readonly<{ preview: PreviewKey; text: PluginTranslate }>) {
  const query = React.useContext(QueryContext)?.get(repositoryKey(preview.repository));
  return query === undefined ? null : <TriagePreviewStatus key={preview.key} query={query} preview={preview} text={text} />;
});
