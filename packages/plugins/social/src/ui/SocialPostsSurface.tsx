import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiContextEnrichmentV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
  Action, Button, ContentInset, defineUiSurface, ErrorState, isPluginActionConfirmationDeclined, LoadingState, Stack, Text,
  projectPluginActionRejectionV1, useExecutePluginAction, usePluginSurfaceActivity, usePluginTranslation, usePublishCurrentUiContext, useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { SOCIAL_ACTIONS, SOCIAL_SETTINGS_PAGE } from '../actionIds.js';
import { draftInput, findUnboundMedia, resolveDraft } from '../postDraft.js';
import { exactComposeAccount, nextSlotResult, publishComposeInput, publishComposeResult, scheduleComposeResult, type PublishComposeInput } from '../composePublication.js';
import { accountKey, projectSocialPublished, type SocialCampaign, type SocialInboxEntry, type SocialInboxReadFailure, type SocialPublishedPost, type SocialQueuedPost } from './model.js';
import { CampaignSiteVisits } from './posts/CampaignSiteVisits.js';
import { PublishedMetrics } from './posts/PublishedMetrics.js';
import { renderNetworkMark } from './posts/postWords.js';
import {
  canSubmitTarget, socialComposerParts, type SocialComposerDraft, type SocialComposerSubmission, type SocialMediaSource, type TargetSettlement,
} from './posts/SocialComposer.js';
import { PublishedReplies } from './posts/PublishedReplies.js';
import { SOCIAL_POSTS_TABS, SocialPostsPage, type SocialPostsTab } from './posts/SocialPostsPage.js';
import { isReschedulableBrokerCredentialFailure, recordedPublicationTime, scheduledCopyUpdateReceipt, type StoredAttachment } from '../postRecords.js';
import {
  DESIGN_HOME_SURFACE, GROWTH_SURFACE, automationProject, projectSocialReadRecovery, providerOperand, readPublishedReplies, readRepliesInbox, readSeoSites, scheduledRowOperand, scheduleProjects, socialRef, useComposeHandoff, useOptionalPlugins, useSocialData, useSocialDrafts, useSocialRead,
  type HistoryRow, type RepliesInboxPage,
} from './surfaceData.js';

const NOTICE_SPACE = { paddingVertical: 4 } as const;

/** A line of the page's feedback, on the text edge of the page or of the open post that shows it. */
function Notice(props: Readonly<{ tone: 'warning' | 'secondary'; value: string }>) {
  return <ContentInset><Stack style={NOTICE_SPACE}><Text {...props} /></Stack></ContentInset>;
}

/** A request about one post: what it came to stays with that post and isn't shown while another one is open. */
function usePostRequest(action: ReturnType<typeof socialRef>, openPostId: string | null) {
  const request = useExecutePluginAction(action);
  const [postId, setPostId] = useState<string | null>(null);
  return {
    execution: isAboutOpenPost(postId, openPostId) ? request.execution : { status: 'idle' } as const,
    execute: (about: string | null, input: Parameters<typeof request.execute>[0]) => {
      // A press while one is under way is ignored, so the request under way keeps its post.
      if (request.execution.status !== 'pending') setPostId(about);
      return request.execute(input);
    },
  };
}

const isAboutOpenPost = (postId: string | null, openPostId: string | null) =>
  postId === null || openPostId === null || postId === openPostId;

const SCHEDULED_POST_CONTEXT_KIND = 'scheduled-post';
const EMPTY_PROJECTS = Object.freeze([]);

function scheduledPostRecord(post: Readonly<{ id: string }>) {
  return { kind: buildQualifiedPluginContributionKey(socialRef(SCHEDULED_POST_CONTEXT_KIND)), id: post.id };
}
const INITIAL_INBOX_STATE = {
  items: [] as readonly SocialInboxEntry[],
  publications: [] as NonNullable<RepliesInboxPage['publications']>,
  needsHistory: false,
  nextCursor: null as string | null,
  loading: false,
  error: null as unknown | null,
  loaded: false,
};

type ScheduledCopyReceipt = ReturnType<typeof scheduledCopyUpdateReceipt.parse>;

async function readVisualProject(host: PluginUiHostApi, serverId: string, project: NonNullable<SocialComposerDraft['project']>) {
  try {
    const { items } = await host.executeAction('projects.list', {
      serverId, machineId: project.machineId, includeUnlisted: true,
    }, {});
    const item = items.find(row => row.machineId === project.machineId && (
      project.workspaceRefId ? row.workspaceAddress.workspaceId === project.workspaceRefId : row.rootPath === project.directory
    ));
    if (item) return {
      projectKey: item.project.projectKey,
      name: item.label ?? item.rootPath,
      ...(item.sourceId ? { sourceId: item.sourceId } : {}),
      checkout: { serverId, workspaceId: item.workspaceAddress.workspaceId, machineId: project.machineId, rootPath: item.rootPath },
    };
  } catch (error) {
    if (!isPluginError(error)) throw error;
  }
}

function ScheduledPostContext({ hostApi, row, reload, undo }: Readonly<{
  hostApi: PluginUiHostApi;
  row: HistoryRow;
  reload: () => void;
  undo: (receipt: ScheduledCopyReceipt) => Promise<boolean>;
}>) {
  const t = usePluginTranslation();
  const { active } = usePluginSurfaceActivity();
  const { id, revision, outcome } = row;
  const label = t('plugins.social.detail.scheduledPost', 'Scheduled post');
  const editLabel = t('plugins.social.action.edit', 'Edit post…');
  const [receipt, setReceipt] = useState<ScheduledCopyReceipt | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [watchedHost, setWatchedHost] = useState<PluginUiHostApi | null>(null);
  const enrichment = useMemo<PluginUiContextEnrichmentV1>(() => ({
    recordRef: { kind: SCHEDULED_POST_CONTEXT_KIND, id },
    entity: { kind: SCHEDULED_POST_CONTEXT_KIND, label, reference: { scheduledPostId: id } },
    ...(active && revision !== undefined && outcome === null && watchedHost === hostApi ? { commands: [{
      title: editLabel,
      actionInputKeys: ['parts'],
      command: { kind: 'executeAction', action: SOCIAL_ACTIONS.scheduledUpdate,
        input: { ...scheduledRowOperand(row), scheduledPostId: id, expectedRevision: revision } },
    }] } : {}),
  }), [active, editLabel, hostApi, id, label, outcome, revision, row, watchedHost]);
  usePublishCurrentUiContext(hostApi, enrichment);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let subscription: { dispose(): void } | undefined;
    void hostApi.watchCurrentUiAction?.(event => {
      if (signal.aborted || event.action !== SOCIAL_ACTIONS.scheduledUpdate || !event.input
        || typeof event.input !== 'object' || !('scheduledPostId' in event.input) || event.input.scheduledPostId !== id) return;
      const parsed = scheduledCopyUpdateReceipt.safeParse(event.result);
      if (!parsed.success || parsed.data.scheduledPostId !== id) return;
      setReceipt(previous => previous && previous.revision >= parsed.data.revision ? previous : parsed.data);
      reload();
    }, { signal }).then(active => {
      if (signal.aborted) active.dispose();
      else {
        subscription = active;
        setWatchedHost(hostApi);
      }
    }).catch(() => { /* The mounted watch can retire when its host closes. */ });
    return () => { controller.abort(); subscription?.dispose(); setWatchedHost(null); };
  }, [active, hostApi, id, reload]);
  if (receipt === null || receipt.revision !== revision || outcome !== null) return null;
  return <Button title={t('plugins.social.edit.undoAgentEdit', 'Undo agent edit')}
    testID="social.detail.undoAgentEdit" variant="secondary" disabled={undoing}
    onPress={async () => {
      setUndoing(true);
      try {
        if (await undo(receipt)) setReceipt(current => current === receipt ? null : current);
      } finally { setUndoing(false); }
    }} />;
}

/** Older callers can still select a tab with launch input. */
function launchTab(launchInput: unknown): SocialPostsTab | undefined {
  const view = launchInput && typeof launchInput === 'object' && 'view' in launchInput ? launchInput.view : undefined;
  return SOCIAL_POSTS_TABS.find(tab => tab === view);
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SocialPostsSurface({ hostApi, launchInput, subPath }) {
  const t = usePluginTranslation();
  const { locale, accountScope } = useSurfaceContext();
  const { active } = usePluginSurfaceActivity();
  const publicationKey = launchInput && typeof launchInput === 'object' && 'publicationKey' in launchInput
    && typeof launchInput.publicationKey === 'string' ? launchInput.publicationKey : undefined;
  const routeTab = SOCIAL_POSTS_TABS.find(tab => tab === subPath);
  const canReplaceLocation = hostApi.version().methods.includes('replacePageLocation');
  const legacyTab = publicationKey ? 'published' : launchTab(launchInput);
  const [localSelection, setLocalSelection] = useState<{ subPath: typeof subPath; tab: SocialPostsTab }>();
  const activeTab = !canReplaceLocation && localSelection && localSelection.subPath === subPath
    ? localSelection.tab : routeTab ?? (subPath ? undefined : legacyTab) ?? 'queue';
  const [composerOpen, setComposerOpen] = useState(false);
  const [inbox, setInbox] = useState(INITIAL_INBOX_STATE);
  // Happier Design's Send to Social: the Composer opens with the handed-over images.
  const handoff = useComposeHandoff(hostApi, launchInput);
  const { accounts, rows, queue, now, timeZone, accountsRead, historyRead, hasHistorySnapshot,
    retryFailedReads, reloadAccounts, reloadHistory } =
    useSocialData(hostApi, activeTab !== 'replies' || composerOpen || handoff !== null || inbox.needsHistory);
  const plugins = useOptionalPlugins(hostApi, accounts.length > 0 || composerOpen || handoff !== null);
  const drafts = useSocialDrafts(hostApi, activeTab === 'queue');
  const resolvedHandoff = handoff === null || handoff === 'preparing' || 'retry' in handoff ? null : handoff;
  const analytics = plugins?.analytics ?? 'unavailable';
  const inboxControllerRef = useRef<AbortController | null>(null);
  const inboxLoadingRef = useRef(false);

  const loadInboxPage = useCallback((cursor: string | null, append: boolean) => {
    if (append && inboxLoadingRef.current) return;
    inboxControllerRef.current?.abort();
    const controller = new AbortController();
    inboxControllerRef.current = controller;
    inboxLoadingRef.current = true;
    setInbox(current => ({ ...current, nextCursor: append ? current.nextCursor : null, loading: true, error: null }));
    void readRepliesInbox(hostApi, controller.signal, cursor).then(
      page => {
        if (controller.signal.aborted) return;
        inboxLoadingRef.current = false;
        setInbox(current => ({
          items: append ? [...current.items, ...page.items] : page.items,
          publications: append ? [...current.publications, ...(page.publications ?? [])] : page.publications ?? [],
          needsHistory: (append && current.needsHistory) || (page.publications === undefined && page.items.length > 0),
          nextCursor: page.nextCursor,
          loading: false,
          error: null,
          loaded: true,
        }));
      },
      error => {
        if (controller.signal.aborted) return;
        inboxLoadingRef.current = false;
        setInbox(current => ({ ...current, loading: false, error }));
      },
    );
  }, [hostApi]);

  useEffect(() => {
    if (!active || activeTab !== 'replies') {
      if (inboxLoadingRef.current) {
        inboxLoadingRef.current = false;
        setInbox(current => ({ ...current, loading: false }));
      }
      return;
    }
    loadInboxPage(null, false);
    return () => { inboxControllerRef.current?.abort(); };
  }, [active, activeTab, loadInboxPage]);

  const loadMoreInbox = useCallback(() => {
    if (!inbox.nextCursor || inbox.loading) return;
    loadInboxPage(inbox.nextCursor, true);
  }, [inbox.loading, inbox.nextCursor, loadInboxPage]);

  const retryInbox = useCallback(() => {
    if (inbox.loaded && inbox.nextCursor) loadInboxPage(inbox.nextCursor, true);
    else loadInboxPage(null, false);
  }, [inbox.loaded, inbox.nextCursor, loadInboxPage]);

  async function openAccountConnection(account: Parameters<typeof hostApi.openConnectedAccounts>[0]) {
    const result = await hostApi.openConnectedAccounts(account);
    reloadAccounts();
    return result;
  }

  async function recoverInboxReplyRead(post: SocialPublishedPost, failure: SocialInboxReadFailure) {
    const account = { service: post.account.service ?? socialRef(post.account.network), accountId: post.account.id };
    let replacement: SocialInboxEntry;
    try {
      if (failure.code === 'reconnect_required') {
        const result = await openAccountConnection(account);
        if (result?.kind !== 'connected') return;
      }
      const { items } = await readPublishedReplies(hostApi, account, failure.postId);
      replacement = { scheduledPostId: failure.scheduledPostId, postId: failure.postId, status: 'available', replies: items };
    } catch (error) {
      if (!isPluginError(error) || error.code === failure.code) return;
      replacement = { ...failure, code: error.code };
    }
    setInbox(current => ({ ...current, items: current.items.map(item => item === failure ? replacement : item) }));
  }

  const [scheduleSitesRequested, setScheduleSitesRequested] = useState(false);
  const needSites = plugins?.seo === 'available' && scheduleSitesRequested;
  const [sitesRead, reloadSites] = useSocialRead(hostApi, needSites ? readSeoSites : null);
  const sites = sitesRead?.status === 'fulfilled' ? sitesRead.value : [];
  const [scheduleProjectsRequested, setScheduleProjectsRequested] = useState(false);
  const projectServerId = accountScope?.serverId;
  const readProjects = useCallback(async (host: PluginUiHostApi, signal: AbortSignal) => {
    if (!projectServerId) return EMPTY_PROJECTS;
    const { items, coverage, truncated } = await host.executeAction('projects.list', { serverId: projectServerId }, { signal });
    const projects = items.flatMap(({ machineId, rootPath, workspaceAddress }) => machineId === undefined ? [] : [{
      machineId, directory: rootPath, workspaceRefId: workspaceAddress.workspaceId,
    }]);
    return projects.length > 0 || (coverage === 'complete' && !truncated) ? projects : null;
  }, [projectServerId]);
  const [projectRead, reloadProjects] = useSocialRead(hostApi, scheduleProjectsRequested && projectServerId ? readProjects : null);
  const accountProjects = projectRead?.status === 'fulfilled' ? projectRead.value
    : projectRead?.status === 'rejected' ? null : undefined;
  const replies = inbox.loaded ? inbox.items : undefined;
  const published = useMemo(() => projectSocialPublished({
    posts: activeTab === 'calendar' ? rows.filter(row => recordedPublicationTime(row.outcome) !== undefined) : rows,
    accounts, analytics, ...(replies ? { replies } : {}),
  }), [activeTab, rows, accounts, analytics, replies]);
  const inboxPublications = useMemo(() => {
    let posts: Parameters<typeof projectSocialPublished>[0]['posts'] = inbox.publications;
    if (inbox.needsHistory) {
      const provided = new Set(posts.map(post => post.id));
      const missing = new Set(inbox.items.map(item => item.scheduledPostId).filter(id => !provided.has(id)));
      posts = [...posts, ...rows.filter(row => missing.has(row.id))];
    }
    return projectSocialPublished({ posts, accounts, analytics, replies: inbox.items });
  }, [accounts, analytics, inbox.items, inbox.needsHistory, inbox.publications, rows]);
  const projects = useMemo(() => scheduleProjects(rows, accountProjects ?? EMPTY_PROJECTS), [rows, accountProjects]);
  function rescheduleGroup(row: HistoryRow) {
    const automationId = row.automation?.automationId;
    if (!automationId) return [row];
    return rows.filter(sibling => sibling.automation?.automationId === automationId &&
      (sibling.id === row.id || sibling.outcome === null || isReschedulableBrokerCredentialFailure(sibling.outcome)));
  }

  const rowsById = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows]);
  const clock = useMemo(() => ({ now, timeZone, locale }), [now, timeZone, locale]);
  const cloudSites = useMemo(
    () => sites.flatMap(site => site.id && site.displayName ? [{ id: site.id, displayName: site.displayName }] : []),
    [sites],
  );
  const [openPostId, setOpenPostId] = useState<string | null>(null);
  const publish = usePostRequest(socialRef(SOCIAL_ACTIONS.publish), openPostId);
  const composerPublish = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.publish));
  const composerPreview = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.preview));
  const composerSchedule = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.schedule));
  const openProjectAdder = useExecutePluginAction('workspace.tabs.open');
  const slot = usePostRequest(socialRef(SOCIAL_ACTIONS.nextSlot), openPostId);
  const prepare = useExecutePluginAction(socialRef(SOCIAL_ACTIONS.mediaPrepare));
  const autoPlug = usePostRequest(socialRef(SOCIAL_ACTIONS.autoPlug), openPostId);
  const cancel = usePostRequest(socialRef(SOCIAL_ACTIONS.scheduledCancel), openPostId);
  const reconcile = usePostRequest(socialRef(SOCIAL_ACTIONS.scheduledReconcile), openPostId);
  const update = usePostRequest(socialRef(SOCIAL_ACTIONS.scheduledUpdate), openPostId);
  const evergreen = usePostRequest(socialRef(SOCIAL_ACTIONS.evergreen), openPostId);

  async function readNextSlot(accounts: readonly HistoryRow['account'][],
    localTime: string, notBefore?: number, excludeScheduledPostId?: string) {
    const result = await slot.execute(excludeScheduledPostId ?? null, { targets: accounts.map(providerOperand), timeZone, preferredTimes: [localTime],
      ...(notBefore === undefined ? {} : { notBefore }),
      ...(excludeScheduledPostId === undefined ? {} : { excludeScheduledPostId }) });
    if (result.status !== 'success') return null;
    const parsed = nextSlotResult.safeParse(result.result);
    return parsed.success ? parsed.data.scheduledAt : null;
  }

  const projectForPost = async (id: string) => {
    const row = rowsById.get(id);
    if (row) return automationProject(row.automation);
    const automationId = inbox.publications.find(publication => publication.id === id)?.automationId;
    if (!automationId) return undefined;
    const result = await hostApi.executeAction('workflow.trigger.list', { automationId }, {});
    return 'sets' in result ? automationProject(result.sets.find(set => set.automationId === automationId)) : undefined;
  };

  // A page has no workspace. An Agent can work from the post's saved project in a Session.
  const requestAgent = async (
    task: string,
    source?: Readonly<{ id: string } | { campaign: SocialCampaign }>,
  ) => {
    const post = source && 'id' in source ? source : undefined;
    const campaign = source && 'campaign' in source ? source.campaign : undefined;
    let project;
    if (post) {
      project = accountScope && await projectForPost(post.id);
    } else if (campaign) {
      const rowIds = [...campaign.scheduled.map(post => post.id), ...campaign.published.map(post => post.recordId)];
      const projects = scheduleProjects(rowIds.flatMap(id => rowsById.get(id) ?? []));
      project = projects.length === 1 ? projects[0] : undefined;
    } else {
      project = rows.map(row => automationProject(row.automation)).find(project => project !== undefined);
    }
    return hostApi.openSideChat({
      kind: 'seed',
      // The post this is about, which can be another one than the post open beside the list.
      record: post ? scheduledPostRecord(post) : null,
      seed: {
        prompt: `Use the social-posting skill. ${task}${post ? ` Scheduled post ID: ${post.id}.` : ''}`,
        skills: ['social-posting'],
        ...(project && accountScope ? { placement: {
          kind: 'exactTarget', serverId: accountScope.serverId, machineId: project.machineId, directory: project.directory,
        } } : {}),
      },
    });
  };

  const [launchFailure, setLaunchFailure] = useState<Readonly<{
    postId: string | null; execution: ReturnType<typeof projectPluginActionRejectionV1>;
  }> | null>(null);
  const tryLaunch = async (postId: string | null, launch: () => Promise<unknown>) => {
    setLaunchFailure(null);
    try {
      await launch();
      return true;
    } catch (error) {
      setLaunchFailure({ postId, execution: projectPluginActionRejectionV1(error, t) });
      return false;
    }
  };
  const openAgent = async (task: string, source?: Parameters<typeof requestAgent>[1]) => {
    await tryLaunch(source && 'id' in source ? source.id : null, () => requestAgent(task, source));
  };

  const [postingRest, setPostingRest] = useState(false);
  const publishParts = async (post: SocialQueuedPost, start: number) => {
    const row = rowsById.get(post.id);
    if (!row) return;
    if (post.account.reconnectRequired) {
      await openAccountConnection({ service: row.account.service, accountId: row.account.accountId });
      return;
    }
    const remaining = row.parts.slice(start);
    const parts = draftInput(remaining);
    if (remaining.some(part => part.media?.some(media => !media.artifactId))) {
      // An app page has no workspace. Resolve relative attachments from the saved project in a Session.
      await openAgent(`Review and publish the saved post with post-publish, passing scheduledPostId and startIndex ${start}.`, post);
      return;
    }
    setPostingRest(start > 0);
    const result = await publish.execute(row.id, {
      ...scheduledRowOperand(row), parts, scheduledPostId: row.id, ...(start ? { startIndex: start } : {}),
      ...(row.contentHash === undefined ? {} : { contentHash: row.contentHash }),
    });
    if (result.status === 'success' || result.status === 'error') reloadHistory();
  };


  async function previewDraft(draft: SocialComposerDraft, keys: ReadonlyMap<string, string>) {
    if (draft.attributionSiteId === undefined) return null;
    const parts = socialComposerParts(draft);
    const result = await composerPreview.execute({
      siteId: draft.attributionSiteId,
      ...(draft.campaign ? { campaign: draft.campaign } : {}),
      ...(draft.keywordListIds?.length ? { keywordListIds: draft.keywordListIds } : {}),
      targets: draft.accounts.map(account => {
        const publicToken = keys.get(accountKey(account.accountId, account.service.localId, account.service.pluginId));
        return { ...providerOperand(account), parts: resolveDraft(parts, draft, account),
          ...(publicToken === undefined ? {} : { publicToken }) };
      }),
    });
    if (result.status !== 'success') return null;
    const parsed = publishComposeInput.safeParse(result.result);
    return parsed.success ? parsed.data : null;
  }

  const submitDraft = async (draft: SocialComposerDraft, tracked?: PublishComposeInput): Promise<SocialComposerSubmission> => {
    const settled = new Map<string, TargetSettlement>();
    const { scheduledAt, project } = draft;
    const parts = socialComposerParts(draft);
    const metadata = {
      ...(draft.campaign ? { campaign: draft.campaign } : {}),
      ...(draft.keywordListIds?.length ? { keywordListIds: draft.keywordListIds } : {}),
    };
    const keyOf = ({ accountId, service }: SocialComposerDraft['accounts'][number]) =>
      accountKey(accountId, service.localId, service.pluginId);
    if (scheduledAt === null) {
      const result = await composerPublish.execute(tracked ?? { ...metadata, targets: draft.accounts.map(account => ({
        ...providerOperand(account), parts: resolveDraft(parts, draft, account),
      })) });
      if (result.status === 'success' || result.status === 'outcomeUnknown') {
        const approvalRequested = result.status === 'success' && isPluginActionApprovalRequestCreated(result.result);
        for (const account of draft.accounts) settled.set(keyOf(account), approvalRequested ? 'approvalRequested' : 'unconfirmed');
        if (result.status === 'success' && !approvalRequested) {
          const receipt = publishComposeResult.safeParse(result.result);
          if (receipt.success) for (const { account, outcome } of receipt.data.targets) {
            const key = keyOf(account);
            if (!settled.has(key)) continue;
            settled.set(key, outcome.status === 'failed' ? { status: 'failed', code: outcome.cause.code }
              : outcome.status === 'outcome_unknown' ? 'unconfirmed'
              : outcome.status === 'published' ? { ...outcome, account } : outcome.status);
          }
        }
        reloadHistory();
      }
      const complete = result.status === 'success' && [...settled.values()].every(value => !canSubmitTarget(value));
      return { complete, settled };
    }
    const scheduleDraft = tracked ?? { ...metadata, targets: draft.accounts.map(account => ({
      ...providerOperand(account), parts: resolveDraft(parts, draft, account),
    })) };
    if (!project) {
      // The Session supplies a project to the same one-Automation schedule request.
      const launched = await tryLaunch(null, () => hostApi.openSideChat({
        kind: 'seed',
        record: null,
        seed: {
          prompt: t('plugins.social.compose.schedulePrompt', 'Schedule these posts together from this project at the selected time.'),
          skills: ['social-posting'],
          currentUiContext: {
            navigation: { area: 'social', screen: 'posts', title: t('plugins.social.compose.title', 'New post') },
            detail: {
              action: buildQualifiedPluginContributionKey(socialRef(SOCIAL_ACTIONS.schedule)),
              input: { ...scheduleDraft, scheduledAt, ...(draft.siteId === undefined ? {} : { siteId: draft.siteId }) },
            },
            commands: [],
          },
        },
      }));
      return launched ? { complete: false, settled, handoff: 'session' } : { complete: false, settled };
    }
    const result = await composerSchedule.execute({ ...scheduleDraft, scheduledAt, project,
      ...(draft.siteId === undefined ? {} : { siteId: draft.siteId }),
      targets: scheduleDraft.targets.map(target => {
        const account = exactComposeAccount(target);
        const cloudCredential = draft.cloudCredentials?.[keyOf(account)];
        return { ...target, ...(cloudCredential === undefined ? {} : { cloudCredential }) };
      }),
    });
    if (result.status === 'success' || result.status === 'outcomeUnknown') {
      const approvalRequested = result.status === 'success' && isPluginActionApprovalRequestCreated(result.result);
      for (const account of draft.accounts) settled.set(keyOf(account), approvalRequested ? 'approvalRequested' : 'unconfirmed');
      if (result.status === 'success' && !approvalRequested) {
        const receipt = scheduleComposeResult.safeParse(result.result);
        if (receipt.success) for (const { account, outcome } of receipt.data.targets) {
          const key = keyOf(account);
          if (!settled.has(key)) continue;
          settled.set(key, outcome.status === 'failed' ? { status: 'failed', code: outcome.cause.code }
            : outcome.status === 'outcome_unknown' ? 'unconfirmed' : 'scheduled');
        }
      }
    }
    reloadHistory();
    return { complete: (result.status === 'success' || result.status === 'outcomeUnknown')
      && [...settled.values()].every(value => !canSubmitTarget(value)), settled };
  };

  const prepareMedia = async (source: SocialMediaSource): Promise<StoredAttachment | null> => {
    // A page has no workspace, so a project file carries the project the composer names (`media.ts` reads it there).
    const result = await prepare.execute(source);
    // The plugin's own Action result: a verified attachment (`media.ts` `prepareMedia`).
    return result.status === 'success' && result.result && typeof result.result === 'object' && 'sha256' in result.result
      ? result.result as unknown as StoredAttachment : null;
  };

  const historyRecovery = useMemo(() => projectSocialReadRecovery(historyRead, t), [historyRead, t]);

  if (handoff !== null && handoff !== 'preparing' && 'retry' in handoff) {
    return <ErrorState title={t('plugins.social.drafts.readFailed', 'Drafts could not be loaded')} onRetry={handoff.retry} />;
  }
  if (handoff === 'preparing') {
    return <LoadingState title={t('plugins.social.loading', 'Reading Social posts')} />;
  }
  const historyFailed = historyRead?.status === 'rejected' && historyRecovery === null;
  const historyReady = historyRead?.status === 'fulfilled';
  const historyState = historyReady ? null
    : historyRecovery ? <Action.Failure execution={historyRecovery} kind="unavailable" />
    : historyFailed
      ? <ErrorState layout={hasHistorySnapshot ? 'line' : undefined}
          title={t('plugins.social.readFailed', 'Social posts could not be loaded')} onRetry={retryFailedReads} />
      : <LoadingState title={t('plugins.social.loading', 'Reading Social posts')} />;
  const result = publish.execution.status === 'success' ? publish.execution.result : null;
  const unconfirmed = result && typeof result === 'object' && 'status' in result && result.status === 'outcome_unknown';
  const cancelled = cancel.execution.status === 'success' ? cancel.execution.result : null;
  const cleanupFailed = cancelled && typeof cancelled === 'object' && 'automationError' in cancelled;
  // The post itself is off; only its schedule's own question is still open.
  const cleanupWaits = cleanupFailed && (cancelled.automationError as Readonly<{ code?: unknown }> | null)?.code === 'approval_required';
  return <SocialPostsPage
    accounts={accounts}
    accountsUnavailable={accountsRead?.status !== 'fulfilled'}
    queue={queue}
    published={published}
    replyPublications={inboxPublications}
    recoverReplyRead={recoverInboxReplyRead}
    onComposerChange={setComposerOpen}
    onOpenPost={setOpenPostId}
    clock={clock}
    networkMark={renderNetworkMark}
    tab={activeTab}
    {...(publicationKey ? { initialPublicationKey: publicationKey } : {})}
    onTabChange={tab => {
      if (canReplaceLocation) void hostApi.replacePageLocation(tab).catch(() => undefined);
      else setLocalSelection({ subPath, tab });
    }}
    historyState={hasHistorySnapshot ? null : historyState}
    repliesPaging={{ hasMore: inbox.nextCursor !== null,
      loading: inbox.loading || (!inbox.loaded && inbox.error === null) || (inbox.needsHistory && historyRead === undefined),
      loadMore: loadMoreInbox }}
    renderScheduledContext={post => {
      const row = rowsById.get(post.id);
      if (!row) return null;
      return <ScheduledPostContext key={row.id} hostApi={hostApi} row={row} reload={reloadHistory}
        undo={async receipt => {
          const result = await update.execute(row.id, {
            ...scheduledRowOperand(row), scheduledPostId: row.id,
            expectedRevision: receipt.revision, parts: receipt.inverseParts,
          });
          if (result.status !== 'success' || isPluginActionApprovalRequestCreated(result.result)) return false;
          reloadHistory();
          return true;
        }} />;
    }}
    onComposerClose={() => {
      setScheduleSitesRequested(false);
      setScheduleProjectsRequested(false);
    }}
    scheduleProjects={projects}
    {...(accountProjects === undefined ? {} : { accountProjects })}
    {...(sitesRead?.status === 'fulfilled' ? { cloudSites } : {})}
    {...(plugins ? { plugins } : {})}
    {...(resolvedHandoff ? { initialCompose: true, initialComposeMedia: resolvedHandoff.attached,
      ...(resolvedHandoff.text ? { initialComposeText: resolvedHandoff.text } : {}),
      ...(resolvedHandoff.draft ? { initialComposeDraft: resolvedHandoff.draft } : {}),
      ...(resolvedHandoff.draftId ? { initialComposeDraftId: resolvedHandoff.draftId } : {}) } : {})}
    drafts={drafts.items}
    composerContextHost={hostApi}
    composer={{
      submit: submitDraft,
      beginSubmission: () => {
        setLaunchFailure(null);
        composerSchedule.reset();
        composerPublish.reset();
        composerPreview.reset();
      },
      ...(projectServerId ? {
        addProject: async () => { await openProjectAdder.execute({ href: `/projects/open?serverId=${encodeURIComponent(projectServerId)}` }); },
        reloadProjects,
      } : {}),
      draftStore: drafts.store,
      previewLinks: previewDraft,
      nextSlot: readNextSlot,
      requestScheduledSites: () => setScheduleSitesRequested(true),
      addSite: () => hostApi.openSurface(GROWTH_SURFACE, { view: 'addSite' }),
      requestScheduleProjects: () => setScheduleProjectsRequested(true),
      prepareMedia,
      previewImage: async (target, signal) => {
        const result = await hostApi.executeAction(socialRef(SOCIAL_ACTIONS.mediaPreview), target, { signal });
        return result && typeof result === 'object' && 'uri' in result && typeof result.uri === 'string' ? result.uri : null;
      },
      designVisual: async (draft, draftId) => {
        const networks = new Set(draft.accounts.map(({ service }) => service.localId));
        const network = networks.size === 1 ? networks.values().next().value : undefined;
        const project = draft.project && projectServerId
          ? await readVisualProject(hostApi, projectServerId, draft.project) : undefined;
        await hostApi.openSurface(DESIGN_HOME_SURFACE, {
          socialDraft: {
            ...(draft.text ? { text: draft.text } : {}), ...(draftId ? { draftId } : {}), ...(network ? { network } : {}),
          },
          ...(project ? { project } : {}),
        });
      },
    }}
    campaignIntents={{
      draftForCampaign: campaign => openAgent(`Draft a social post for my review in campaign ${JSON.stringify(campaign.tag)}${campaign.keywordListIds.length ? `, using Keyword Lists ${JSON.stringify(campaign.keywordListIds)} from Happier SEO` : ''}.`, { campaign }),
      renderMeasured: (campaign, render) => <CampaignSiteVisits key={campaign.tag} host={hostApi} campaign={campaign}>{render}</CampaignSiteVisits>,
    }}
    scheduleApprovalPending={composerSchedule.pendingApproval !== null}
    composerFailure={<>
      <Action.Failure execution={openProjectAdder.execution} />
      {composerSchedule.execution.status === 'error' && composerSchedule.execution.code === 'growth_social_plan_required'
        ? <Text tone="warning" value={t('plugins.social.compose.cloud.planRequired',
          'Scheduling from Home needs a plan that includes Cloud Social posts. You can still schedule from a Machine.')} />
        : composerSchedule.execution.status === 'error' && ['growth_media_delivery_unavailable', 'growth_worker_recipient_unavailable'].includes(composerSchedule.execution.code)
          ? <Text tone="warning" value={t('plugins.social.compose.cloud.mediaUnavailable',
            'This Home isn’t set up to publish images and videos. Schedule from a Machine, or ask the person who runs this Home.')} />
          : <Action.Failure execution={composerSchedule.execution} />}
      {[composerPublish.execution, composerPreview.execution, prepare.execution, slot.execution].map((execution, index) => execution.status === 'error'
        ? <Action.Failure key={`composer:${index}`} execution={execution} /> : null)}
    </>}
    feedback={<>
      {hasHistorySnapshot ? historyState : null}
      {!accountsRead && historyReady ? <LoadingState layout="line" title={t('plugins.social.loadingAccounts', 'Reading connected accounts')} /> : null}
      {drafts.failed && historyReady
        ? <ErrorState layout="line" title={t('plugins.social.drafts.readFailed', 'Drafts could not be loaded')} onRetry={drafts.reload} /> : null}
      {accountsRead?.status === 'rejected'
        ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')}
          {...(historyFailed ? {} : { onRetry: retryFailedReads })} /> : null}
      {sitesRead?.status === 'rejected'
        ? <ErrorState layout="line" title={t('plugins.social.settings.readFailed', 'Some Social details could not be loaded')} onRetry={reloadSites} /> : null}
      {launchFailure && isAboutOpenPost(launchFailure.postId, openPostId) && <Action.Failure execution={launchFailure.execution} />}
      {!isPluginActionConfirmationDeclined(update.execution) && <Action.Failure execution={update.execution} />}
      {publish.execution.status === 'error' && publish.execution.code === 'scheduled_parts_mismatch'
        ? <Notice tone="warning" value={t('plugins.social.publish.changedMeanwhile',
          'This post was changed in the meantime, so nothing was sent just now. Look at it, then press {action} again.', {
            action: postingRest ? t('plugins.social.action.postRest', 'Post the rest') : t('plugins.social.action.postNow', 'Post now'),
          })} />
        : <Action.Failure execution={publish.execution} />}
      {[cancel.execution, reconcile.execution, evergreen.execution, autoPlug.execution].map((execution, index) => <Action.Failure key={index} execution={execution} />)}
      {resolvedHandoff?.refused.map(({ position, reason }) => {
        const refusal = projectPluginActionRejectionV1(reason, t);
        return <Text key={`handoff:${position}`} tone="warning" testID={`social.compose.handoffRefused.${position}`}
          value={t('plugins.social.compose.handoffRefusedImage', 'Image {position} from Design could not be attached: {reason} Send it again from Design.',
            { position: position + 1, reason: 'message' in refusal ? refusal.message : '' })} />;
      })}
      {activeTab === 'replies' && inbox.error !== null
        ? <ErrorState layout="line" title={t('plugins.social.replies.inboxFailed', 'Replies could not be loaded')} onRetry={retryInbox} /> : null}
      {activeTab === 'replies' && inbox.needsHistory && historyFailed
        ? <ErrorState layout="line" title={t('plugins.social.readFailed', 'Social posts could not be loaded')} onRetry={retryFailedReads} /> : null}
      {unconfirmed ? <Notice tone="warning" value={t('plugins.social.publish.unconfirmed', 'The network did not confirm the post. Check the profile before trying again.')} /> : null}
      {cleanupWaits ? <Notice tone="secondary" value={t('plugins.social.cancel.cleanupApproval', 'Post cancelled, it won\u2019t go out. Switching off its empty schedule waits for your approval.')} />
        : cleanupFailed ? <Notice tone="warning" value={t('plugins.social.cancel.cleanup', 'Post cancelled. The schedule could not be disabled in Automations.')} /> : null}
    </>}
    intents={{
      draftWithAgent: () => openAgent('Draft a social post for my review.'),
      editWithAgent: post => openAgent('Review and edit this scheduled post.', post),
      reschedule: post => openAgent('Help me reschedule this missed post.', post),
      rescheduleAccounts: post => {
        const row = rowsById.get(post.id);
        if (!row?.automation?.automationId) return [];
        return rescheduleGroup(row).map(({ account: { service, accountId } }) => {
            const key = accountKey(accountId, service.localId, service.pluginId);
            const account = accounts.find(candidate => accountKey(candidate.id, candidate.network, candidate.service?.pluginId) === key);
            return account?.displayName ?? accountId;
          });
      },
      relinkFile: post => openAgent('Help me relink the missing attachment for this post.', post),
      nextSlot: (post, localTime, notBefore) => {
        const row = rowsById.get(post.id);
        return row ? readNextSlot(rescheduleGroup(row).map(sibling => sibling.account), localTime, notBefore, row.id) : Promise.resolve(null);
      },
      saveScheduled: async (post, patch) => {
        const row = rowsById.get(post.id);
        if (!row) return false;
        if (patch.parts && findUnboundMedia(patch.parts)) {
          await openAgent(`Prepare the content digest for these exact parts, then update the scheduled post for my approval: ${JSON.stringify(draftInput(patch.parts))}`, post);
          return false;
        }
        const result = await update.execute(row.id, { ...scheduledRowOperand(row), scheduledPostId: row.id,
          ...(patch.expectedRevision === undefined ? {} : { expectedRevision: patch.expectedRevision }),
          ...(patch.parts === undefined ? {} : { parts: draftInput(patch.parts) }),
          ...(patch.scheduledAt === undefined ? {} : { scheduledAt: patch.scheduledAt }),
        });
        if (isPluginActionConfirmationDeclined(result)) return 'approval_declined';
        if (result.status === 'error' && result.code === 'broker_operation_unavailable') return 'not_changed';
        if (result.status === 'error' && result.code === 'scheduled_post_revision_conflict') reloadHistory();
        if (result.status !== 'success') return false;
        if (!isPluginActionApprovalRequestCreated(result.result)) reloadHistory();
        return true;
      },
      reconcile: async (post, resolution) => {
        const row = rowsById.get(post.id);
        if (!row) return false;
        const result = await reconcile.execute(row.id, { ...scheduledRowOperand(row), scheduledPostId: row.id, resolution });
        if (result.status === 'success' || result.status === 'error') reloadHistory();
        return result.status === 'success';
      },
      postNow: post => publishParts(post, 0),
      postTheRest: post => post.attention?.kind === 'partial' && publishParts(post, post.attention.failedIndex),
      cancel: async post => {
        const result = await cancel.execute(post.id, { scheduledPostId: post.id });
        if (result.status === 'success' || result.status === 'error') reloadHistory();
      },
      reconnect: async post => {
        const row = rowsById.get(post.id);
        if (row) await openAccountConnection({ service: row.account.service, accountId: row.account.accountId });
      },
      verifyOnProfile: post => post.attention?.kind === 'notConfirmed' && post.attention.profileUrl && hostApi.openExternalLink(post.attention.profileUrl),
      openLink: url => hostApi.openExternalLink(url),
      replyWithAgent: (reply, post) => openAgent(`Draft a reply to ${reply.id} on post ${reply.postId} for my review.`, { id: post.recordId }),
      renderPublishedMetrics: (post, narrow) => <PublishedMetrics key={`metrics:${post.account.network}:${post.account.id}:${post.id}`}
        host={hostApi} post={post} clock={clock} narrow={narrow}
        {...(analytics === 'available' ? {} : { onAddAnalytics: () => openAgent('Set up Happier Analytics for my site so Social posts show site clicks and sign-ups.') })} />,
      addAnalytics: () => openAgent('Set up Happier Analytics for my site so Social posts show site clicks and sign-ups.'),
      scheduleAutoPlug: async (post, plug) => {
        // The follow-up is an Automation on a project: the post's own, else the one the queue last scheduled from.
        const project = (await projectForPost(post.recordId)) ?? projects[0];
        if (!project) {
          // No project is known here, so a Session in one schedules it; the page claims nothing until it does.
          await openAgent(`Schedule a follow-up reply with social-auto-plug-schedule, ${plug.delayMinutes} minutes after the post went out, from this post's project. Reply text: ${JSON.stringify(plug.text)}.`, { id: post.recordId });
          return false;
        }
        const result = await autoPlug.execute(post.recordId, { scheduledPostId: post.recordId, part: { text: plug.text }, delayMinutes: plug.delayMinutes, project });
        return result.status === 'success' && !isPluginActionApprovalRequestCreated(result.result);
      },
      repostEvergreen: async post => {
        const result = await evergreen.execute(post.recordId, { scheduledPostId: post.recordId });
        if (result.status === 'success' || result.status === 'error') reloadHistory();
      },
      rewordEvergreen: post => openAgent('Reword this evergreen post so it reads fresh, then repost it with evergreen-queue and parts.', { id: post.recordId }),
      renderPublishedReplies: (post, postId) => <PublishedReplies key={JSON.stringify([post.recordId, postId])} host={hostApi} account={post.account} postId={postId} />,
      openSettings: () => hostApi.openSurface(socialRef(SOCIAL_SETTINGS_PAGE)),
    }}
  />;
});

export default renderSurface;
