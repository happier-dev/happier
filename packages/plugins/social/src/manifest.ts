import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { connectedAccounts } from './accounts.js';
import { SOCIAL_ACTIONS as ids, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE, SOCIAL_PURPOSE, SOCIAL_SETTINGS_PAGE } from './actionIds.js';
import { part, parts, scheduledPosts, selection, sha256, text } from './postRecords.js';
import { accountInfo, prepareContentHash, replies, reply } from './posting.js';
import { BSKY_DEFAULT_SERVICE, BSKY_VIDEO_SERVICE } from './providers/bluesky.js';
import { LINKEDIN_API } from './providers/linkedin.js';
import { X_API } from './providers/x.js';
import { cancelScheduled, fire, fireInput, listScheduled, PUBLISH_SCHEDULED, publish, publishInput, publishScheduled, reconcile, reconcileInput, schedule, scheduleInput, updateInput, updateScheduled } from './scheduled.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
const global = { scopes: ['global'] as const, surfaces, placementBindings: [] };
const safe = { ...global, dangerLevel: 'safe' as const, readOnly: true };
const effect = { ...global, dangerLevel: 'externalSideEffect' as const };
const network = 'social-api';
const workspace = 'social-media';
const storage = 'social-storage';
const selected = {
    hostAccess: [SOCIAL_PURPOSE, network],
    connectedAccountPurposeBindings: [{ path: 'account', purpose: SOCIAL_PURPOSE }],
};
const posting = { ...effect, ...selected, hostAccess: [...selected.hostAccess, workspace] };
const accountField = { path: 'account', title: 'Connected Account' };
const postsField = { path: 'parts', title: 'Posts', preview: { kind: 'postThread' as const } };
// The SDK requires a confirmationWhen predicate to waive confirmation on valid input.
const needsScheduledPost = { op: 'not', predicate: { op: 'truthy', path: 'scheduledPostId' } } as const;
const closed = { policy: 'closed' } as const;

export const actions = {
    [ids.accountInfo]: {
        ...safe, ...selected, title: 'Read social account',
        inputSchema: defineProtocolObject({ account: selection }, closed), run: accountInfo,
    },
    [ids.contentHash]: {
        ...safe, hostAccess: [workspace], title: 'Read social post content digest',
        inputSchema: defineProtocolObject({ parts }, closed), run: prepareContentHash,
    },
    [ids.publish]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Publish a social post',
        inputSchema: publishInput,
        confirmation: { title: 'Publish these posts?', inputFields: [accountField, postsField] }, run: publish,
    },
    [ids.schedule]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Schedule a social post',
        inputSchema: scheduleInput, run: schedule,
        confirmation: { title: 'Schedule these posts?', inputFields: [accountField, postsField,
            { path: 'scheduledAt', title: 'Scheduled time' }, { path: 'project', title: 'Project' }] },
    },
    [ids.scheduledPublish]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], surfaces: ['agent', 'plugin'] as const,
        title: 'Publish a scheduled social post', confirmationWhen: needsScheduledPost,
        confirmation: { title: 'Publish the scheduled post?' }, inputSchema: fireInput, run: fire,
    },
    [ids.repliesList]: {
        ...safe, ...selected, title: 'List replies to a social post',
        inputSchema: defineProtocolObject({ account: selection, postId: text, cursor: text.optional() }, closed), run: replies,
    },
    [ids.reply]: {
        ...posting, title: 'Reply to a social post',
        inputSchema: defineProtocolObject({ account: selection, postId: text, parentCommentId: text.optional(), part, contentHash: sha256.optional() }, closed),
        confirmation: { title: 'Publish this reply?', inputFields: [accountField, { path: 'postId', title: 'Post' }, { path: 'part', title: 'Reply' }] },
        run: reply,
    },
    [ids.scheduledList]: {
        ...safe, hostAccess: [storage], title: 'List scheduled social posts',
        inputSchema: defineProtocolObject({ cursor: text.optional() }, closed), run: listScheduled,
    },
    [ids.scheduledReconcile]: {
        ...global, ...selected, dangerLevel: 'writesRemote' as const, hostAccess: [...selected.hostAccess, storage],
        title: 'Reconcile a scheduled social post', inputSchema: reconcileInput, run: reconcile,
        confirmation: { title: 'Record the verified publication outcome?',
            body: 'Confirm the original send has stopped before recording a verified result.',
            inputFields: [accountField, { path: 'scheduledPostId', title: 'Scheduled post' }, { path: 'resolution', title: 'Result' }] },
    },
    [ids.scheduledUpdate]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Update a scheduled social post',
        inputSchema: updateInput, run: updateScheduled,
        confirmation: { title: 'Update this scheduled post?', inputFields: [accountField, postsField,
            { path: 'scheduledAt', title: 'Scheduled time' }] },
    },
    [ids.scheduledCancel]: {
        ...global, dangerLevel: 'writesRemote' as const, confirmationWhen: needsScheduledPost,
        confirmation: { title: 'Cancel the scheduled post?' }, hostAccess: [storage],
        title: 'Cancel a scheduled social post', inputSchema: defineProtocolObject({ scheduledPostId: text }, closed), run: cancelScheduled,
    },
};

export const plugin = definePlugin({
    id: SOCIAL_PLUGIN_ID, version: '0.0.0', displayName: 'Social',
    description: 'Publish and schedule social posts. Read and answer replies where the connected account supports it.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    hostAccess: { required: [
        { id: storage, capability: 'storage.account', reason: 'Store scheduled posts and publication outcomes with their Account.', scope: { enabled: true } },
        { id: network, capability: 'network', reason: 'Connect to social platforms and send posts and media.', scope: {
            targets: [
                ...[X_API, 'https://x.com', LINKEDIN_API, 'https://www.linkedin.com', BSKY_DEFAULT_SERVICE, BSKY_VIDEO_SERVICE]
                    .map(origin => ({ kind: 'fixedOrigin' as const, origin })),
                { kind: 'connectedAccountOrigin', service: 'bluesky' },
            ],
            methods: ['GET', 'POST', 'PUT'],
        } },
        { id: workspace, capability: 'filesystem', reason: 'Read selected post attachments in the workspace.',
            scope: { locations: [{ root: 'workspace' }], access: ['read'] } },
    ], optional: [
        { id: SOCIAL_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected social account.',
            scope: { serviceRefs: ['x', 'linkedin', 'bluesky'], operations: ['select', 'use'], materializationKinds: ['environment'] } },
    ] },
    connectedAccountDescriptors: connectedAccounts,
    accountCollections: { 'scheduled-posts': scheduledPosts },
    actions,
    workflows: { [PUBLISH_SCHEDULED]: publishScheduled },
    skills: { 'social-posting': { directory: 'skills/social-posting' } },
    ui: {
        views: [{ id: SOCIAL_POSTS_PAGE, container: 'appPage', target: { kind: 'app' },
            title: { key: 'plugins.social.posts.title', fallback: 'Posts' }, renderer: 'social-posts' }],
        renderers: [
            { id: 'social-settings', kind: 'reactNative', artifact: 'social-settings-native',
                requiredHostMethods: ['executeAction', 'openConnectedAccounts', 'openSurface', 'writeClipboard'] },
            { id: 'social-posts', kind: 'reactNative', artifact: 'social-posts-native',
                requiredHostMethods: ['executeAction', 'openNewSession', 'openExternalLink', 'openConnectedAccounts', 'openSurface'] },
        ],
        settingsGroups: [{ id: 'social-settings-group', title: 'Social' }],
        settingsPages: [{ id: SOCIAL_SETTINGS_PAGE, group: { kind: 'plugin', localId: 'social-settings-group' }, title: 'Social', renderer: 'social-settings' }],
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const { activate, collectionMigrations } = plugin;
