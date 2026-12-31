import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { parseQualifiedPluginActionId, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { projectPluginActionRejectionV1, usePluginHostReadiness, usePluginSurfaceActivity, usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { seoSitesListRef } from '@happier-dev/seo-protocol/v1';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '../actionIds.js';
import { socialComposeLaunchInput, type SocialComposeMedia } from '../composeLaunch.js';
import { socialDraft } from '../drafts.js';
import { attachment, closed, scheduledPosts, text, type ScheduledCalendarRange } from '../postRecords.js';
import { readSitePage, type SocialSeoSite } from '../siteSelection.js';
import { nativeProviders } from '../providerRegistry.js';
import type { Replies } from '../providers/contract.js';
import { postingAccountProfiles } from '../providerProtocol.js';
import {
  accountKey, projectSocialQueue, type SocialAccountFacts, type SocialInboxEntry, type SocialOptionalPlugin, type SocialOutcome, type SocialPartFacts, type SocialProviderFacts,
} from './model.js';
import type { SocialDraftContent, SocialDraftSlot, SocialDraftStore } from './posts/draftAutosave.js';
import type { SocialScheduleProject } from './posts/SocialComposer.js';

type ProviderOperand = Readonly<{ account: HistoryRow['account'] }> | Readonly<{ contributedAccount: HistoryRow['account'] }>;

/** Exactly one key is present, so the result is a plain JSON Action input. */
export function providerOperand(account: HistoryRow['account']): ProviderOperand {
  return account.service.pluginId === SOCIAL_PLUGIN_ID ? { account } : { contributedAccount: account };
}

export const socialRef = (localId: string) => ({ pluginId: SOCIAL_PLUGIN_ID, localId });

export async function readPublishedReplies(
  host: PluginUiHostApi,
  account: HistoryRow['account'],
  postId: string,
  signal?: AbortSignal,
  cursor?: string,
): Promise<Replies> {
  return await host.executeAction(socialRef(SOCIAL_ACTIONS.repliesList), {
    ...providerOperand(account), postId, ...(cursor ? { cursor } : {}),
  }, { signal, machineAvailability: 'current' }) as Replies;
}

type Automation = PluginActionResultById['workflow.trigger.list']['sets'][number];
export type HistoryRow = Readonly<{
  id: string;
  account: Readonly<{ service: ReturnType<typeof socialRef>; accountId: string }>;
  teamId?: string;
  scheduledAt: number;
  parts: readonly SocialPartFacts[];
  outcome: SocialOutcome | null;
  automation: Automation | null;
  revision?: number;
  contentHash?: string;
  campaign?: string;
  keywordListIds?: readonly string[];
  publicToken?: string;
}>;

export function scheduledRowOperand({ account, teamId }: Pick<HistoryRow, 'account' | 'teamId'>): ProviderOperand & Readonly<{ teamId?: string }> {
  return { ...providerOperand(account), ...(teamId === undefined ? {} : { teamId }) };
}

function readScheduledPage(host: PluginUiHostApi, input: Record<string, JsonValue>, signal: AbortSignal) {
  return readSavedPosts(host, SOCIAL_ACTIONS.scheduledList, input, signal);
}

async function readSavedPosts(host: PluginUiHostApi, action: string, input: Record<string, JsonValue>, signal: AbortSignal) {
  try {
    return await host.executeAction(socialRef(action), input, { signal, machineAvailability: 'current' });
  } catch (error) {
    signal.throwIfAborted();
    // The host presents its own Machine availability. Storage and execution failures still reach Social's retry UI.
    if (isPluginError(error) && error.diagnostics?.some(({ code }) =>
      code === 'plugin_surface_contributed_action_unavailable:binding_missing'
      || code === 'plugin_surface_contributed_action_unavailable:interaction_disabled')) return undefined;
    throw error;
  }
}

async function readHistory(host: PluginUiHostApi, signal: AbortSignal, calendar?: ScheduledCalendarRange) {
  const rows: HistoryRow[] = [];
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const pageInput: Record<string, JsonValue> = {};
    if (cursor) pageInput.cursor = cursor;
    if (calendar) pageInput.calendar = calendar;
    const result = await readScheduledPage(host, pageInput, signal);
    if (result === undefined) return rows;
    if (!result || typeof result !== 'object' || !('items' in result) || !('nextCursor' in result) || !Array.isArray(result.items)
      || (result.nextCursor !== null && typeof result.nextCursor !== 'string')) {
      throw new PluginError({ code: 'social_history_unavailable' });
    }
    rows.push(...(result.items as readonly HistoryRow[]));
    cursor = result.nextCursor;
  } while (cursor);
  return rows;
}

const savedDrafts = defineProtocolObject({ items: defineProtocolArray(defineProtocolObject({ draft: socialDraft, revision: defineProtocolNumber({}) }, closed)) }, closed);
const savedAt = defineProtocolObject({ id: text, revision: defineProtocolNumber({}).optional() }, closed);

/** A draft as the page holds it. `work`: what is being done to it, or could not be. */
export type SocialDraftEntry = Readonly<{
  slot: SocialDraftSlot;
  draft: SocialDraftContent;
  work?: 'saving' | 'deleting' | 'saveFailed' | 'deleteFailed';
}>;

async function readDrafts(host: PluginUiHostApi, signal: AbortSignal, draftId?: string): Promise<readonly SocialDraftEntry[]> {
  const result = await readSavedPosts(host, SOCIAL_ACTIONS.draftsList, draftId === undefined ? {} : { draftId }, signal);
  if (result === undefined) {
    // Without a Machine nobody knows whether this draft exists, so it must not pass for absent.
    if (draftId !== undefined) throw new PluginError({ code: 'social_storage_unavailable' });
    return [];
  }
  return savedDrafts.parse(result).items.map(({ draft: { id, ...draft }, revision }) => ({ slot: { id, revision }, draft }));
}

/** Posts someone started and has not sent. A write shows at once; the next visit reads what other devices saved. */
export function useSocialDrafts(host: PluginUiHostApi, enabled: boolean) {
  const writes = useRef(0);
  // A list read while a write finished may predate it.
  const [readList] = useState(() => async (target: PluginUiHostApi, signal: AbortSignal) => {
    for (;;) {
      const before = writes.current;
      const items = await readDrafts(target, signal);
      if (before === writes.current) return items;
    }
  });
  const [read, reload] = useSocialRead(host, readList, enabled);
  const [items, setItems] = useState<readonly SocialDraftEntry[]>([]);
  useEffect(() => {
    if (read?.status !== 'fulfilled') return;
    setItems(current => {
      const own = current.filter(item => item.work !== undefined);
      return [...own, ...read.value.filter(({ slot }) => !own.some(item => item.slot.id === slot.id))];
    });
  }, [read]);
  const unsaved = useRef({ slots: new Set<SocialDraftSlot>(), reported: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const store = useMemo<SocialDraftStore>(() => {
    const edit: SocialDraftStore['edit'] = async (slot, changed) => {
      const { slots } = unsaved.current;
      if (changed) slots.add(slot); else slots.delete(slot);
      if (unsaved.current.reported === slots.size > 0) return;
      unsaved.current.reported = slots.size > 0;
      await host.setUnsavedChanges(slots.size > 0).catch(() => undefined);
    };
    const send = async (slot: SocialDraftSlot, draft: SocialDraftContent | null) => {
      const basis = slot.revision === undefined ? {} : { expectedRevision: slot.revision };
      try {
        const result = await host.executeAction(socialRef(draft ? SOCIAL_ACTIONS.draftsSave : SOCIAL_ACTIONS.draftsDelete),
          (draft ? { draft: { ...draft, id: slot.id }, ...basis } : { draftId: slot.id, ...basis }) as unknown as JsonValue, {});
        const parsed = savedAt.safeParse(result);
        return parsed.success ? parsed.data : null;
      } catch { return null; }
    };
    return {
      edit,
      write(slot, draft) {
        const work = draft ? 'saving' : 'deleting';
        const settle = (next: SocialDraftEntry['work'] | null) => setItems(current => current.flatMap(item =>
          item.slot !== slot || item.work !== work || (draft && item.draft !== draft) ? [item]
            : next === null ? [] : [{ slot, draft: item.draft, ...(next ? { work: next } : {}) }]));
        setItems(current => {
          const shown = draft ?? current.find(item => item.slot === slot)?.draft;
          return [...shown ? [{ slot, draft: shown, work } as const] : [],
            ...current.filter(item => item.slot !== slot && item.slot.id !== slot.id)];
        });
        const done = queue.current.then(async () => {
          if (!draft) await edit(slot, false);
          const saved = await send(slot, draft);
          if (!saved) { settle(draft ? 'saveFailed' : 'deleteFailed'); return false; }
          const other = saved.id !== slot.id;
          slot.id = saved.id;
          slot.revision = saved.revision;
          writes.current += 1;
          settle(draft ? undefined : null);
          if (draft) await edit(slot, false);
          // Another device saved newer text under the old id: show it beside this one.
          if (other || !draft) reload();
          return true;
        });
        queue.current = done;
        return done;
      },
    };
  }, [host, reload]);
  return { items, failed: read?.status === 'rejected', reload, store };
}

export const NATIVE_PROVIDERS: readonly SocialProviderFacts[] = nativeProviders.map(provider => ({ ...provider, service: socialRef(provider.id) }));

export async function readProviders(host: PluginUiHostApi, signal: AbortSignal): Promise<readonly SocialProviderFacts[]> {
  try {
    const result = await host.executeAction(socialRef(SOCIAL_ACTIONS.providersList), {}, { signal, machineAvailability: 'current' });
    if (result && typeof result === 'object' && 'providers' in result && Array.isArray(result.providers)) {
      return result.providers as unknown as readonly SocialProviderFacts[];
    }
  } catch { signal.throwIfAborted(); }
  return NATIVE_PROVIDERS;
}

export async function readConnectedAccounts(host: PluginUiHostApi, signal: AbortSignal) {
  const { accounts } = await host.executeAction('connectedServices.accounts.list', {}, { signal });
  return accounts;
}

export function projectConnectedSocialAccounts(
  accounts: Awaited<ReturnType<typeof readConnectedAccounts>>,
  providers: readonly SocialProviderFacts[],
): SocialAccountFacts[] {
  const contributedProviders = new Map(providers.map(provider =>
    [JSON.stringify([provider.service.pluginId, provider.service.localId]), provider]));
  return accounts.flatMap(({ account }) => {
    const { accountId, service } = account.ref;
    const network = service.localId;
    const provider = service.pluginId === SOCIAL_PLUGIN_ID
      ? undefined
      : contributedProviders.get(JSON.stringify([service.pluginId, network]));
    if (service.pluginId !== SOCIAL_PLUGIN_ID && !provider) return [];
    const name = account.displayName ?? accountId;
    return [{
      id: accountId, network, service, handle: name, displayName: name, reconnectRequired: account.status === 'needs_reauth',
      ...(account.secretLocation === 'broker' ? { secretLocation: account.secretLocation } : {}),
      ...(provider === undefined ? {} : { networkLabel: provider.displayName }),
    }];
  });
}

/** The computers' names by id. One the host has no name for yet is left out, so its id never reads as one. */
async function readMachineNames(host: PluginUiHostApi, signal: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const result = await host.executeAction('machines.list', { refresh: true }, { signal });
  const { items = [] } = result as { items?: readonly { machineId?: string; label?: string }[] };
  return new Map(items.flatMap(({ machineId, label }) => machineId && label && label !== machineId ? [[machineId, label]] : []));
}

async function readAccounts(host: PluginUiHostApi, signal: AbortSignal) {
  const accounts = await readConnectedAccounts(host, signal);
  const providers = accounts.some(({ account }) => account.ref.service.pluginId !== SOCIAL_PLUGIN_ID)
    ? await readProviders(host, signal)
    : [];
  return projectConnectedSocialAccounts(accounts, providers);
}

export async function readScheduledAttention(host: PluginUiHostApi, signal: AbortSignal) {
  const result = await readScheduledPage(host, { summary: true }, signal);
  if (result === undefined) return undefined;
  if (!result || typeof result !== 'object' || !('needYou' in result) || typeof result.needYou !== 'number') {
    throw new PluginError({ code: 'social_history_unavailable' });
  }
  return result.needYou;
}

async function readPostingAccounts(host: PluginUiHostApi, signal: AbortSignal, accounts: SocialAccountFacts[]): Promise<SocialAccountFacts[]> {
  const targets = accounts.filter(account => !account.reconnectRequired).map(account =>
    providerOperand({ service: account.service ?? socialRef(account.network), accountId: account.id }));
  if (targets.length === 0) return accounts;
  try {
    const result = await host.executeAction(socialRef(SOCIAL_ACTIONS.accountInfoList), { targets }, { signal, machineAvailability: 'current' });
    const parsed = postingAccountProfiles.safeParse(result);
    if (!parsed.success) return accounts;
    const profiles = new Map(parsed.data.accounts.map(({ account: { service, accountId }, info }) =>
      [accountKey(accountId, service.localId, service.pluginId), info]));
    return accounts.map(account => ({ ...account, ...profiles.get(accountKey(account.id, account.network, account.service?.pluginId)) }));
  } catch {
    signal.throwIfAborted();
    return accounts;
  }
}

/**
 * One Action from each optional plugin Social reaches; the runtime's own discovery says whether it is installed and
 * enabled here (`unknown_action` or a disabled refusal both read as unavailable).
 */
const OPTIONAL_PLUGIN_PROBES = {
  design: 'happier.design/actions/guide',
  seo: 'happier.seo/actions/keywords/list',
  analytics: 'happier.telemetry/actions/events/referral-channels',
} as const;
type OptionalPluginName = keyof typeof OPTIONAL_PLUGIN_PROBES;

const seoKeywordsList = parseQualifiedPluginActionId(OPTIONAL_PLUGIN_PROBES.seo)!;
export async function readCampaignKeywordLists(host: PluginUiHostApi, signal: AbortSignal) {
  const items: { id: string; name: string }[] = [];
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page: JsonValue = await host.executeAction(seoKeywordsList, cursor ? { cursor } : {}, { signal });
    if (!page || typeof page !== 'object' || Array.isArray(page) || !('items' in page)
      || !Array.isArray(page.items) || !('nextCursor' in page)
      || (page.nextCursor !== null && typeof page.nextCursor !== 'string')) {
      throw new PluginError({ code: 'social_keyword_lists_unavailable' });
    }
    for (const list of page.items) {
      if (!list || typeof list !== 'object' || Array.isArray(list) || typeof list.id !== 'string' || typeof list.name !== 'string') {
        throw new PluginError({ code: 'social_keyword_lists_unavailable' });
      }
      items.push({ id: list.id, name: list.name });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

async function readOptionalPlugins(host: PluginUiHostApi, signal: AbortSignal) {
  const probe = async (id: string): Promise<SocialOptionalPlugin> => {
    try {
      await host.executeAction('action.spec.get', { id, includeOutputSchema: false }, { signal });
      return 'available';
    } catch {
      signal.throwIfAborted();
      return 'unavailable';
    }
  };
  const names = Object.keys(OPTIONAL_PLUGIN_PROBES) as OptionalPluginName[];
  const found = await Promise.all(names.map(name => probe(OPTIONAL_PLUGIN_PROBES[name])));
  return Object.fromEntries(names.map((name, index) => [name, found[index]!])) as Record<OptionalPluginName, SocialOptionalPlugin>;
}

export function useSocialRead<T>(
  host: PluginUiHostApi,
  read: ((host: PluginUiHostApi, signal: AbortSignal) => Promise<T>) | null,
  enabled = true,
) {
  const { active } = usePluginSurfaceActivity();
  // A Machine that comes back answers what it could not while it was away.
  const { revision: machineReadmission } = usePluginHostReadiness();
  const [revision, setRevision] = useState(0);
  const [readResult, setReadResult] = useState<{
    host: PluginUiHostApi; read: typeof read; result: PromiseSettledResult<T>; lastValue: T | undefined;
  }>();
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!active || !enabled || !read) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read(host, signal).then(
      value => { if (!signal.aborted) setReadResult({ host, read, result: { status: 'fulfilled', value }, lastValue: value }); },
      reason => {
        if (signal.aborted) return;
        setReadResult(previous => ({
          host, read, result: { status: 'rejected', reason },
          lastValue: previous?.host === host && previous.read === read ? previous.lastValue : undefined,
        }));
      },
    );
    return () => controller.abort();
  }, [active, enabled, host, machineReadmission, read, revision]);
  const current = readResult?.host === host && readResult.read === read ? readResult : undefined;
  return [current?.result, reload, current?.lastValue] as const;
}

/**
 * A read the host refused with its own recovery, such as Add a machine on an Account with no Machine, is presented
 * with that recovery rather than as a Social read failure to retry. Null for every other result.
 */
export function projectSocialReadRecovery(read: PromiseSettledResult<unknown> | undefined,
  t: Parameters<typeof projectPluginActionRejectionV1>[1]) {
  const error = read?.status === 'rejected' ? read.reason : undefined;
  return isPluginError(error) && error.remediation?.kind === 'openSettings' ? projectPluginActionRejectionV1(error, t) : null;
}

/** Happier Design's home, where Design visual makes the image a post's Send to Social brings back. */
export const DESIGN_HOME_SURFACE = { pluginId: 'happier.design', localId: 'design-home' } as const;

/** Happier SEO's Growth page, which holds the Sites. */
export const GROWTH_SURFACE = { pluginId: seoSitesListRef.pluginId, localId: 'growth' } as const;

/**
 * Attach the images another plugin handed the Posts page (`socialComposeLaunchInput`) through `media/prepare`, one call
 * per image; captured digests are kept, so no image is read here. The saved draft they belong to comes with them. `null` when the launch is not a hand-over.
 */
export function useComposeHandoff(host: PluginUiHostApi, launchInput: unknown) {
  const parsed = useMemo(() => socialComposeLaunchInput.safeParse(launchInput), [launchInput]);
  const read = useMemo(() => {
    if (!parsed.success) return null;
    const { draftId, media } = parsed.data.compose;
    return async (target: PluginUiHostApi, signal: AbortSignal) => {
      // A draft that is gone leaves the images in a new post; one that can't be read stops here, so nothing is written over it.
      const draft = draftId === undefined ? undefined : (await readDrafts(target, signal, draftId))[0];
      const settled = await Promise.allSettled(media.map(async ({ designReport, ...entry }): Promise<SocialComposeMedia> => {
        const prepared = await target.executeAction(socialRef(SOCIAL_ACTIONS.mediaPrepare), entry, { signal });
        const verified = attachment.parse(prepared);
        if (designReport === undefined) return verified;
        // Preparation verified the capture at this revision against its recorded Artifact body.
        return { ...verified, artifactId: entry.artifactId, artifactRevision: entry.artifactRevision, designReport };
      }));
      const attached = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      // Each refused image keeps its hand-over position and the owner's typed rejection for the page to project.
      const refused = settled.flatMap((result, position) => result.status === 'rejected' ? [{ position, reason: result.reason as unknown }] : []);
      return { attached, refused, draft };
    };
  }, [parsed]);
  const [result, retry] = useSocialRead(host, read);
  if (!parsed.success) return null;
  if (result?.status === 'rejected') return { retry };
  if (result?.status !== 'fulfilled') return 'preparing';
  return { ...result.value, text: parsed.data.compose.text, draftId: parsed.data.compose.draftId };
}

/** Undefined while discovery runs; the page treats that as not installed so nothing offers what may be absent. */
export function useOptionalPlugins(host: PluginUiHostApi, enabled: boolean) {
  const [read] = useSocialRead(host, readOptionalPlugins, enabled);
  return read?.status === 'fulfilled' ? read.value : undefined;
}

export function useSocialHistoryChanges(reloadHistory: () => void, historyEnabled = true) {
  const { active } = usePluginSurfaceActivity();
  const dataClient = usePluginUiDataClientOrNull();
  useEffect(() => {
    if (!active || !historyEnabled || !dataClient) return;
    const controller = new AbortController();
    const watches: Readonly<{ dispose(): void }>[] = [];
    const selections = [
      { kind: 'kv', key: scheduledPosts.id },
      { kind: 'collection', collectionId: scheduledPosts.id },
    ] as const;
    for (const selection of selections) {
      void dataClient.watchAccountData(selection, () => {
        if (!controller.signal.aborted) reloadHistory();
      }, { signal: controller.signal }).then(opened => {
        if (controller.signal.aborted) opened.dispose();
        else watches.push(opened);
      }).catch(() => { /* The history read still has its ordinary recovery actions. */ });
    }
    return () => {
      controller.abort();
      for (const watch of watches) watch.dispose();
    };
  }, [active, dataClient, historyEnabled, reloadHistory]);
}

export function useSocialData(host: PluginUiHostApi, historyEnabled: boolean) {
  const [accountsRead, reloadAccounts] = useSocialRead(host, readAccounts);
  const qualifiedAccounts = accountsRead?.status === 'fulfilled' ? accountsRead.value : null;
  const readProfiles = useMemo(() => {
    if (!qualifiedAccounts?.length) return null;
    return async (host: PluginUiHostApi, signal: AbortSignal) => ({
      accounts: qualifiedAccounts,
      profiles: await readPostingAccounts(host, signal, qualifiedAccounts),
    });
  }, [qualifiedAccounts]);
  const [profilesRead] = useSocialRead(host, readProfiles);
  const [historyRead, reloadHistory, historyRows] = useSocialRead(host, readHistory, historyEnabled);
  useSocialHistoryChanges(reloadHistory, historyEnabled);
  const namesNeeded = historyRead?.status === 'fulfilled' && historyRead.value.some(row => row.automation?.project?.machineId);
  const [machineNamesRead] = useSocialRead(host, readMachineNames, namesNeeded);
  const retryFailedReads = useCallback(() => {
    if (historyRead?.status === 'rejected') reloadHistory();
    if (accountsRead?.status === 'rejected') reloadAccounts();
  }, [accountsRead, historyRead, reloadAccounts, reloadHistory]);
  const data = useMemo(() => {
    const accounts = profilesRead?.status === 'fulfilled' && profilesRead.value.accounts === qualifiedAccounts
      ? profilesRead.value.profiles : qualifiedAccounts ?? [];
    const rows = historyRows ?? [];
    const machineNames = machineNamesRead?.status === 'fulfilled' ? machineNamesRead.value : undefined;
    const now = Date.now();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const queue = projectSocialQueue({ accounts, now, timeZone, posts: rows.map(row => {
      const { automation } = row;
      const machineName = machineNames?.get(automation?.project?.machineId ?? '') ?? '';
      return {
        ...row, accountId: row.account.accountId, service: row.account.service, machineName, automationEnabled: automation?.enabled ?? false,
        ...(automation?.missedSchedules?.some(scheduled => scheduled.dueAt === row.scheduledAt)
          ? { occurrence: { state: 'missed' as const, machineName } } : {}),
      };
    }) });
    return { accounts, rows, queue, now, timeZone };
  }, [qualifiedAccounts, profilesRead, historyRows, machineNamesRead]);
  return { ...data, accountsRead, historyRead, hasHistorySnapshot: historyRows !== undefined,
    retryFailedReads, reloadAccounts, reloadHistory };
}

/** A row's Automation project as `post-schedule` and `social-auto-plug-schedule` take it (no Session placement). */
export function automationProject(automation: Automation | null | undefined): SocialScheduleProject | undefined {
  const project = automation?.project;
  // A Home that starts Sessions in the cloud has no computer to read the post's files from.
  if (!project || project.machineId === undefined) return undefined;
  return { machineId: project.machineId, directory: project.directory,
    ...(project.workspaceRefId === undefined ? {} : { workspaceRefId: project.workspaceRefId }) };
}

/** Most recently used Projects first, with current saved addresses where available. */
export function scheduleProjects(
  rows: readonly HistoryRow[],
  accountProjects: readonly SocialScheduleProject[] = [],
): readonly SocialScheduleProject[] {
  const keyOf = (project: SocialScheduleProject) => JSON.stringify([project.machineId, project.directory]);
  const seen = new Map<string, SocialScheduleProject>();
  for (const row of [...rows].sort((left, right) => right.scheduledAt - left.scheduledAt)) {
    const project = automationProject(row.automation);
    if (!project) continue;
    const key = keyOf(project);
    if (!seen.has(key)) seen.set(key, project);
  }
  for (const project of accountProjects) seen.set(keyOf(project), project);
  return [...seen.values()];
}

export type RepliesInboxPage = Readonly<{
  items: readonly SocialInboxEntry[];
  publications?: readonly InboxPublication[];
  nextCursor: string | null;
}>;

type InboxPublication = Pick<HistoryRow, 'id' | 'account' | 'parts' | 'outcome' | 'scheduledAt'>
  & Readonly<{ automationId: string | null }>;

/** One page of `replies/inbox`: published posts and what their networks returned, with its continuation cursor. */
export async function readRepliesInbox(
  host: PluginUiHostApi,
  signal: AbortSignal,
  cursor?: string | null,
): Promise<RepliesInboxPage> {
  const result: JsonValue = await host.executeAction(
    socialRef(SOCIAL_ACTIONS.repliesInbox),
    cursor ? { cursor } : {},
    { signal, machineAvailability: 'current' },
  );
  if (
    !result
    || typeof result !== 'object'
    || !('items' in result)
    || !Array.isArray(result.items)
    || ('publications' in result && !Array.isArray(result.publications))
    || ('nextCursor' in result && result.nextCursor !== null && typeof result.nextCursor !== 'string')
  ) {
    throw new PluginError({ code: 'social_replies_unavailable' });
  }
  // The plugin's own Action result (`posting.ts` `repliesInbox`).
  return {
    items: result.items as unknown as readonly SocialInboxEntry[],
    ...('publications' in result ? { publications: result.publications as unknown as readonly InboxPublication[] } : {}),
    nextCursor: typeof result.nextCursor === 'string' ? result.nextCursor : null,
  };
}

export type { SocialSeoSite } from '../siteSelection.js';

/** Read the Sites eligible for the requested composer operation. */
export async function readSeoSites(host: PluginUiHostApi, signal: AbortSignal): Promise<readonly SocialSeoSite[]> {
  const sites: SocialSeoSite[] = [];
  let cursor: string | undefined;
  do {
    const page = readSitePage(await host.executeAction(seoSitesListRef, cursor === undefined ? {} : { cursor },
      { signal, machineAvailability: 'current' }));
    sites.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return sites;
}
