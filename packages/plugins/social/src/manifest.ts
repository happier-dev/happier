import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { connectedAccounts } from './accounts.js';
import { SOCIAL_ACTIONS as ids, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE, SOCIAL_PURPOSE, SOCIAL_SETTINGS_PAGE } from './actionIds.js';
import { part, parts, scheduledCalendarRange, scheduledPosts, providerOperand, sha256, text } from './postRecords.js';
import { accountInfo, accountInfoList, listProviders, prepareContentHash, previewPublication, publishedMetrics, publishedSiteVisits, replies, repliesInbox, reply } from './posting.js';
import { composeAccount, previewPublicationInput } from './composePublication.js';
import { prepareMedia, prepareMediaInput, previewImage, previewImageInput } from './media.js';
import { draftOverrideFields } from './postDraft.js';
import { BSKY_DEFAULT_SERVICE, BSKY_VIDEO_SERVICE } from './providers/bluesky.js';
import { LINKEDIN_API } from './providers/linkedin.js';
import { X_API } from './providers/x.js';
import { cancelScheduled, fire, fireInput, listScheduled, nextSlot, nextSlotInput, PUBLISH_SCHEDULED, publish, publishInput, publishScheduled, reconcile, reconcileInput, schedule, scheduleInput, updateInput, updateScheduled } from './scheduled.js';

import { registerSocialProviderPoint } from './contributedProviders.js';
import { nativeProviders } from './providerRegistry.js';
import { socialProviderProtocol } from './providerProtocol.js';
import { autoPlugInput, creatorWorkflows, evergreenInput, learningInput, queueEvergreen, scheduleAutoPlug, weeklyLearning } from './workflows.js';
import { DEVTO_ORIGIN } from './providers/devto.js';
import { INSTAGRAM_GRAPH, FACEBOOK_GRAPH, FACEBOOK_VIDEO, THREADS_GRAPH } from './providers/metaGraph.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
const global = { scopes: ['global'] as const, surfaces, placementBindings: [] };
const safe = { ...global, dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const };
// A post, a reply or a scheduled post goes out in the Account's own name.
const effect = { ...global, dangerLevel: 'externalSideEffect' as const, changesAccount: true };
const network = 'social-api';
const workspace = 'social-media';
const storage = 'social-storage';
const selected = {
    hostAccess: [SOCIAL_PURPOSE, network],
    connectedAccountPurposeBindings: [{ path: 'account', purpose: SOCIAL_PURPOSE }],
};
const posting = { ...effect, ...selected, hostAccess: [...selected.hostAccess, workspace] };
const accountField = { path: 'account', title: 'Connected Account' };
const contributedAccountField = { path: 'contributedAccount', title: 'Provider account' };
const postsField = { path: 'parts', title: 'Posts', preview: { kind: 'postThread' as const } };
const overrideFields = [
    { path: 'overridesByNetwork', title: 'Network overrides' },
    { path: 'overridesByAccount', title: 'Account overrides' },
];
// The SDK requires a confirmationWhen predicate to waive confirmation on valid input.
const needsScheduledPost = { op: 'not', predicate: { op: 'or', any: [
    { op: 'truthy', path: 'scheduledPostId' }, { op: 'truthy', path: 'targets' },
] } } as const;
const importsProjectFile = { op: 'and', all: [
    { op: 'truthy', path: 'project' },
    { op: 'not', predicate: { op: 'truthy', path: 'artifactId' } },
] } as const;
const closed = { policy: 'closed' } as const;

export const actions = {
    [ids.providersList]: {
        ...safe, title: 'List Social providers', inputSchema: defineProtocolObject({}, closed), run: listProviders,
    },
    [ids.nextSlot]: {
        ...safe, title: 'Find the next available Social slot', inputSchema: nextSlotInput, run: nextSlot,
    },
    [ids.preview]: {
        ...safe, title: 'Preview tracked links in a social draft',
        inputSchema: previewPublicationInput, run: previewPublication,
    },
    [ids.autoPlug]: {
        ...effect, hostAccess: [storage], title: 'Schedule a follow-up reply', inputSchema: autoPlugInput, run: scheduleAutoPlug,
        confirmation: { title: 'Schedule this follow-up reply?', inputFields: [
            { path: 'scheduledPostId', title: 'Published post' }, { path: 'part', title: 'Reply' },
        ] },
    },
    [ids.metrics]: {
        ...safe, ...selected, hostAccess: [...selected.hostAccess, storage], title: 'Read published post metrics',
        inputSchema: defineProtocolObject({
            ...providerOperand, postId: text, scheduledPostId: text.optional(),
            // Older callers still supply this field. The retained Site owns attribution.
            telemetry: defineProtocolObject({ serverId: text, environmentId: text }, closed).optional(),
        }, closed), run: publishedMetrics,
    },
    [ids.siteVisits]: {
        ...safe, hostAccess: [storage], title: 'Read site visits of published posts',
        inputSchema: defineProtocolObject({ scheduledPostIds: defineProtocolArray(text, { minItems: 1 }) }, closed), run: publishedSiteVisits,
    },
    [ids.evergreen]: {
        ...effect, hostAccess: [storage], title: 'Review an evergreen publication', inputSchema: evergreenInput, run: queueEvergreen,
        // An Automation chooses a retained receipt; the delegated Publish Action reviews the actual copy.
        confirmationWhen: { op: 'truthy' as const, path: 'scheduledPostId' },
        confirmation: { title: 'Review this evergreen publication?', inputFields: [
            { path: 'scheduledPostId', title: 'Original post' }, { path: 'revisedParts', title: 'Revised posts', preview: { kind: 'postThread' as const } },
            ...overrideFields,
        ] },
    },
    [ids.weeklyLearning]: {
        ...global, dangerLevel: 'writesRemote' as const, hostAccess: [storage], title: { key: 'plugin.social.workflows.socialWeeklyLearning.title', fallback: 'Write weekly Social takeaways' },
        inputSchema: learningInput, run: weeklyLearning,
        confirmation: { title: 'Write weekly Social takeaways?' },
    },
    [ids.accountInfo]: {
        ...safe, ...selected, title: 'Read social account',
        inputSchema: defineProtocolObject({ ...providerOperand }, closed), run: accountInfo,
    },
    [ids.accountInfoList]: {
        ...safe, title: 'Read social account profiles',
        inputSchema: defineProtocolObject({ targets: defineProtocolArray(composeAccount, { minItems: 1 }) }, closed), run: accountInfoList,
    },
    [ids.contentHash]: {
        ...safe, ...selected, hostAccess: [SOCIAL_PURPOSE, workspace], title: 'Read social post content digest',
        inputSchema: defineProtocolObject({ ...providerOperand, parts, ...draftOverrideFields }, closed), run: prepareContentHash,
    },
    [ids.mediaPrepare]: {
        ...global, hostAccess: [workspace], title: 'Prepare a social media attachment', dangerLevel: 'writesRemote' as const,
        readOnly: { op: 'not' as const, predicate: importsProjectFile },
        confirmationWhen: { presentUserUi: false, default: importsProjectFile, cli: importsProjectFile },
        confirmation: { title: 'Save a Project file as an attachment?', inputFields: [{ path: 'path', title: 'File' }] },
        inputSchema: prepareMediaInput, run: prepareMedia,
    },
    [ids.mediaPreview]: {
        ...safe, returnsContent: 'files' as const, hostAccess: [workspace], title: 'Preview an attached Social image',
        inputSchema: previewImageInput, run: previewImage,
    },
    [ids.publish]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Publish a social post',
        connectedAccountPurposeBindings: [{ path: 'account', manyPath: 'targets.[].account', purpose: SOCIAL_PURPOSE }],
        inputSchema: publishInput,
        confirmation: {
            title: 'Publish these posts?', inputFields: [accountField, contributedAccountField, postsField, ...overrideFields],
            variant: {
                when: { op: 'truthy' as const, path: 'targets' }, title: 'Publish to these accounts?',
                inputFields: [{ path: 'targets.[].parts', title: 'Posts', preview: { kind: 'postThread' as const,
                    accountPaths: ['targets.[].account', 'targets.[].contributedAccount'],
                } }],
            },
        }, run: publish,
    },
    [ids.schedule]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Schedule a social post',
        connectedAccountPurposeBindings: [{ path: 'account', manyPath: 'targets.[].account', purpose: SOCIAL_PURPOSE }],
        inputSchema: scheduleInput, run: schedule,
        confirmation: { title: 'Schedule these posts?', inputFields: [accountField, contributedAccountField, postsField, ...overrideFields,
            { path: 'scheduledAt', title: 'Scheduled time' }, { path: 'project', title: 'Project' }],
            variant: {
                when: { op: 'truthy' as const, path: 'targets' }, title: 'Schedule posts for these accounts?',
                inputFields: [{ path: 'targets.[].parts', title: 'Posts', preview: { kind: 'postThread' as const,
                    accountPaths: ['targets.[].account', 'targets.[].contributedAccount'],
                } }, { path: 'scheduledAt', title: 'Scheduled time' }, { path: 'project', title: 'Project' }],
            } },
    },
    [ids.scheduledPublish]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], surfaces: ['agent', 'plugin'] as const,
        connectedAccountPurposeBindings: [{ path: 'account', manyPath: 'targets.[].account', purpose: SOCIAL_PURPOSE }],
        title: 'Publish a scheduled social post', confirmationWhen: needsScheduledPost,
        confirmation: { title: 'Publish the scheduled post?' }, inputSchema: fireInput, run: fire,
    },
    [ids.repliesList]: {
        ...safe, ...selected, title: 'List replies to a social post',
        inputSchema: defineProtocolObject({ ...providerOperand, postId: text, cursor: text.optional() }, closed), run: replies,
    },
    [ids.repliesInbox]: {
        ...safe, ...selected, hostAccess: [...selected.hostAccess, storage], title: 'Read recent replies to published posts',
        inputSchema: defineProtocolObject({ ...providerOperand, cursor: text.optional() }, closed), run: repliesInbox,
    },
    [ids.reply]: {
        ...posting, title: 'Reply to a social post',
        inputSchema: defineProtocolObject({ ...providerOperand, postId: text, parentCommentId: text.optional(), part, contentHash: sha256.optional() }, closed),
        confirmation: { title: 'Publish this reply?', inputFields: [accountField, contributedAccountField, { path: 'postId', title: 'Post' }, { path: 'part', title: 'Reply' }] },
        run: reply,
    },
    [ids.scheduledList]: {
        ...safe, hostAccess: [storage], title: 'List scheduled social posts',
        inputSchema: defineProtocolObject({ cursor: text.optional(), campaign: text.optional(), summary: defineProtocolLiteral(true).optional(),
            calendar: scheduledCalendarRange.optional() }, closed),
        inputHints: { fields: [{ path: 'calendar', title: 'Publication range', widget: 'json' as const,
            description: 'Publications whose receipt falls in this range. Omit calendar to list queued posts.' }] },
        run: listScheduled,
    },
    [ids.scheduledReconcile]: {
        ...global, ...selected, dangerLevel: 'writesRemote' as const, changesAccount: true, hostAccess: [...selected.hostAccess, storage],
        title: 'Reconcile a scheduled social post', inputSchema: reconcileInput, run: reconcile,
        confirmation: { title: 'Record the verified publication outcome?',
            body: 'Confirm the original send has stopped before recording a verified result.',
            inputFields: [accountField, contributedAccountField, { path: 'scheduledPostId', title: 'Scheduled post' }, { path: 'resolution', title: 'Result' }] },
    },
    [ids.scheduledUpdate]: {
        ...posting, hostAccess: [...posting.hostAccess, storage], title: 'Update a scheduled social post',
        inputSchema: updateInput, run: updateScheduled,
        confirmation: { title: 'Update this scheduled post?', inputFields: [accountField, contributedAccountField, postsField, ...overrideFields,
            { path: 'scheduledAt', title: 'Scheduled time' }] },
    },
    [ids.scheduledCancel]: {
        ...global, dangerLevel: 'writesRemote' as const, changesAccount: true, confirmationWhen: needsScheduledPost,
        confirmation: { title: 'Cancel the scheduled post?' }, hostAccess: [storage],
        title: 'Cancel a scheduled social post', inputSchema: defineProtocolObject({ scheduledPostId: text }, closed), run: cancelScheduled,
    },
};

const translationLocales = ['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const;
const translations = translationLocales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));

export const plugin = definePlugin({
    id: SOCIAL_PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugins.social.title', fallback: 'Social' },
    description: { key: 'plugin.social.description', fallback: 'Publish and schedule social posts. Read and answer replies where the connected account supports it.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    hostAccess: { required: [
        { id: storage, capability: 'storage.account', reason: 'Store scheduled posts and publication outcomes with their Account.', scope: { enabled: true } },
        { id: network, capability: 'network', reason: 'Connect to social platforms and send posts and media.', scope: {
            targets: [
                ...[X_API, 'https://x.com', LINKEDIN_API, 'https://www.linkedin.com', BSKY_DEFAULT_SERVICE, BSKY_VIDEO_SERVICE, DEVTO_ORIGIN, INSTAGRAM_GRAPH, FACEBOOK_GRAPH, FACEBOOK_VIDEO, THREADS_GRAPH, 'https://api.instagram.com']
                    .map(origin => ({ kind: 'fixedOrigin' as const, origin })),
                { kind: 'connectedAccountOrigin', service: 'bluesky' },
                { kind: 'connectedAccountOrigin', service: 'mastodon' },
            ],
            methods: ['GET', 'POST', 'PUT'],
        } },
        { id: workspace, capability: 'filesystem', reason: 'Read selected post attachments in the workspace.',
            scope: { locations: [{ root: 'workspace' }], access: ['read'] } },
        // Required: Social is bundled, and a bundled plugin has no install review that could select optional access.
        { id: SOCIAL_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected social account.',
            scope: { serviceRefs: nativeProviders.map(provider => provider.id), operations: ['select', 'use'], materializationKinds: ['environment'] } },
    ], optional: [] },
    contributionPoints: { providers: socialProviderProtocol.point() },
    connectedAccountDescriptors: connectedAccounts,
    accountCollections: { 'scheduled-posts': scheduledPosts },
    actions,
    resources: Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
        kind: 'asset' as const,
        path: `src/i18n/${locale}.json`,
        contentType: 'application/json',
    }])),
    workflows: { [PUBLISH_SCHEDULED]: publishScheduled, ...creatorWorkflows },
    skills: { 'social-posting': { directory: 'skills/social-posting',
            description: { key: 'plugin.social.skills.socialPosting', fallback: 'Draft, publish, and schedule posts or replies for a connected social account. Use for launch announcements, release updates, and social inbox work.' } } },
    ui: {
        translations,
        views: [{ id: SOCIAL_POSTS_PAGE, container: 'appPage', target: { kind: 'app' },
            title: { key: 'plugins.social.title', fallback: 'Social' }, icon: 'send', renderer: 'social-posts' }],
        renderers: [
            { id: 'social-settings', kind: 'reactNative', artifact: 'social-settings-native',
                requiredHostMethods: ['executeAction', 'openConnectedAccounts', 'openSurface', 'writeClipboard'] },
            { id: 'social-posts', kind: 'reactNative', artifact: 'social-posts-native',
                requiredHostMethods: ['executeAction', 'openSideChat', 'publishCurrentUiContext', 'watchCurrentUiAction', 'openExternalLink', 'openConnectedAccounts', 'openSurface'] },
        ],
        settingsGroups: [{ id: 'social-settings-group', title: 'Social' }],
        settingsPages: [{ id: SOCIAL_SETTINGS_PAGE, group: { kind: 'plugin', localId: 'social-settings-group' }, title: 'Social', renderer: 'social-settings' }],
    },
});

registerSocialProviderPoint(plugin.contributionPoints.providers);

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const { activate, collectionMigrations } = plugin;
