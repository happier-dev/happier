import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PURPOSE } from './actionIds.js';
import { closed, text } from './postRecords.js';
import { cancelScheduled } from './scheduleState.js';

const accountExecution = {
    target: 'account', invokingUi: true, account: { artifactId: 'social-account', exportName: 'activateAccount' },
} as const;

import { publishInput, scheduleInput, updateInput } from './scheduleInputs.js';
import { scheduleFromAccount, publishFromAccount, updateFromAccount } from './accountPublications.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
const global = { scopes: ['global'] as const, surfaces, placementBindings: [] };
// A post, a reply or a scheduled post goes out in the Account's own name. The person's press beside its text is their yes; everyone else asks.
const effect = { ...global, dangerLevel: 'externalSideEffect' as const, changesAccount: true, confirmationWhen: { presentUserUi: false } };
const network = 'social-api';
const storage = 'social-storage';
const selected = {
    hostAccess: [SOCIAL_PURPOSE, network],
    connectedAccountPurposeBindings: [{ path: 'account', purpose: SOCIAL_PURPOSE }],
};
const posting = { ...effect, ...selected, hostAccess: [...selected.hostAccess, storage] };
const accountField = { path: 'account', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } };
const contributedAccountField = { path: 'contributedAccount', title: { key: 'plugins.social.text.providerAccount', fallback: 'Provider account' } };
const postsField = { path: 'parts', title: { key: 'plugins.social.text.posts', fallback: 'Posts' }, preview: { kind: 'postThread' as const } };
/** The same facts when one press covers several accounts. */
const targetFields = [
    { ...accountField, path: 'targets.[].account' }, { ...contributedAccountField, path: 'targets.[].contributedAccount' },
    { ...postsField, path: 'targets.[].parts', preview: { ...postsField.preview, accountPaths: ['targets.[].account', 'targets.[].contributedAccount'] } },
];
const projectFields = [
    { path: 'project.machineId', title: { key: 'bundledPlugins.shared.machine', fallback: 'Machine' } },
    { path: 'project.directory', title: { key: 'bundledPlugins.shared.project', fallback: 'Project' } },
];
const scheduleQuestion = {
    title: { key: 'plugins.social.text.scheduleThesePostsQuestion', fallback: 'Schedule these posts?' },
    inputFields: [accountField, contributedAccountField, postsField, ...targetFields,
        { path: 'scheduledAt', title: { key: 'plugins.social.text.scheduledTime', fallback: 'Scheduled time' } }, ...projectFields],
};
export const socialAccountActions = {
    [SOCIAL_ACTIONS.publish]: {
        ...posting, execution: accountExecution, title: { key: 'plugins.social.text.publishASocialPost', fallback: 'Publish a social post' },
        connectedAccountPurposeBindings: [{ path: 'account', manyPath: 'targets.[].account', purpose: SOCIAL_PURPOSE }],
        inputSchema: publishInput,
        confirmation: {
            title: { key: 'plugins.social.text.publishThesePostsQuestion', fallback: 'Publish these posts?' }, inputFields: [accountField, contributedAccountField, postsField],
            variant: {
                when: { op: 'truthy' as const, path: 'targets' }, title: { key: 'plugins.social.text.publishToTheseAccountsQuestion', fallback: 'Publish to these accounts?' },
                inputFields: targetFields,
            },
        }, run: publishFromAccount,
    },
    [SOCIAL_ACTIONS.schedule]: {
        ...posting, execution: accountExecution, title: { key: 'plugins.social.text.scheduleASocialPost', fallback: 'Schedule a social post' },
        connectedAccountPurposeBindings: [{ path: 'account', manyPath: 'targets.[].account', purpose: SOCIAL_PURPOSE }],
        inputSchema: scheduleInput, run: scheduleFromAccount,
        confirmation: { ...scheduleQuestion, variant: { when: { op: 'truthy' as const, path: 'siteId' }, ...scheduleQuestion,
            body: { key: 'plugins.social.compose.cloud.disclosure', fallback: 'Your Home can read this post and its media, because it publishes them for you.' } } },
    },
    [SOCIAL_ACTIONS.scheduledUpdate]: {
        ...posting, execution: accountExecution, title: { key: 'plugins.social.text.updateAScheduledSocialPost', fallback: 'Update a scheduled social post' },
        inputSchema: updateInput, run: updateFromAccount,
        confirmation: { title: { key: 'plugins.social.text.updateThisScheduledPostQuestion', fallback: 'Update this scheduled post?' }, inputFields: [accountField, contributedAccountField, postsField,
            { path: 'scheduledAt', title: { key: 'plugins.social.text.scheduledTime', fallback: 'Scheduled time' } }] },
    },

    [SOCIAL_ACTIONS.scheduledCancel]: {
        execution: accountExecution, scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: [],
        dangerLevel: 'writesRemote', changesAccount: true, hostAccess: ['social-storage'],
        confirmationWhen: { presentUserUi: false, default: { op: 'not', predicate: { op: 'or', any: [
            { op: 'truthy', path: 'scheduledPostId' }, { op: 'truthy', path: 'targets' },
        ] } } },
        confirmVerb: { key: 'plugins.social.text.removeScheduledPost', fallback: 'Remove post' },
        confirmation: { title: { key: 'plugins.social.text.cancelTheScheduledPostQuestion', fallback: 'Remove this post from the schedule?' },
            body: { key: 'plugins.social.text.cancelTheScheduledPostConsequence', fallback: 'It won\u2019t go out.' } },
        title: { key: 'plugins.social.text.cancelAScheduledSocialPost', fallback: 'Cancel a scheduled social post' },
        inputSchema: defineProtocolObject({ scheduledPostId: text }, closed),
        run: cancelScheduled,
    },
} as const;
