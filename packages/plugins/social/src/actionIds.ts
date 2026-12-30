export const SOCIAL_PLUGIN_ID = 'happier.social';
export const SOCIAL_PURPOSE = 'social';
export const SOCIAL_SETTINGS_PAGE = 'social';
export const SOCIAL_POSTS_PAGE = 'posts';
export const SOCIAL_WEEKLY_LEARNING = 'social-weekly-learning';
export const SOCIAL_ACTIONS = {
    providersList: 'providers-list',
    preview: 'publication-preview',
    metrics: 'published-metrics',
    siteVisits: 'published-site-visits',
    evergreen: 'evergreen-queue',
    autoPlug: 'social-auto-plug-schedule',
    weeklyLearning: 'write-weekly-learnings',
    accountInfo: 'account-info',
    accountInfoList: 'account-info/list',
    publish: 'post-publish',
    contentHash: 'post-content-hash',
    mediaPrepare: 'media/prepare',
    mediaPreview: 'media/preview',
    schedule: 'post-schedule',
    scheduleOnComputer: 'post-schedule/on-computer',
    scheduledUpdateOnComputer: 'scheduled-update/on-computer',
    publishOnComputer: 'post-publish/on-computer',
    scheduledPublish: 'post-scheduled-publish',
    repliesList: 'post-replies-list',
    repliesInbox: 'replies/inbox',
    reply: 'post-reply',
    scheduledList: 'scheduled-list',
    nextSlot: 'scheduled-next-slot',
    scheduledCancel: 'scheduled-cancel',
    scheduledUpdate: 'scheduled-update',
    scheduledReconcile: 'scheduled-reconcile',
    draftsList: 'drafts/list',
    draftsSave: 'drafts/save',
    draftsDelete: 'drafts/delete',
    proposalsRead: 'proposals/read',
    proposalsSave: 'proposals/save',
} as const;

export function socialActionId(localId: typeof SOCIAL_ACTIONS[keyof typeof SOCIAL_ACTIONS]) {
    return `${SOCIAL_PLUGIN_ID}/actions/${localId}` as const;
}
