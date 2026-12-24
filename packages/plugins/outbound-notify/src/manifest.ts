import { definePlugin } from '@happier-dev/plugin-sdk';
import { senders } from './send.js';

export const outboundNotifyPlugin = definePlugin({
  id: 'happier.outbound-notify', version: '0.0.0', displayName: { key: 'bundledPlugins.outboundNotify.name', fallback: 'Outbound notifications' },
  description: { key: 'bundledPlugins.outboundNotify.description', fallback: 'Send notifications to ntfy, Teams Workflows, Mattermost, Gotify and Pushover.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [], optional: [] },
  settings: {
    'ntfy-settings': { version: 1, title: 'ntfy', target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'ntfy-url', title: { key: 'bundledPlugins.outboundNotify.text.serverUrl', fallback: 'Server URL' }, description: { key: 'bundledPlugins.outboundNotify.text.rootUrlOfTheNtfyServerSuch', fallback: 'Root URL of the ntfy server, such as https://ntfy.sh/.' }, schema: { type: 'string' } },
      { id: 'ntfy-topic', title: { key: 'bundledPlugins.outboundNotify.text.topic', fallback: 'Topic' }, schema: { type: 'string' } },
      { id: 'ntfy-token', title: { key: 'bundledPlugins.outboundNotify.text.accessToken', fallback: 'Access token' }, description: { key: 'bundledPlugins.outboundNotify.text.optionalForPublicTopicsLinkASaved', fallback: 'Optional for public topics. Link a Saved Secret for a protected topic.' }, schema: { type: 'string' }, secret: true },
    ] },
    'teams-settings': { version: 1, title: { key: 'bundledPlugins.outboundNotify.text.teamsWorkflows', fallback: 'Teams Workflows' }, target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'teams-url', title: { key: 'bundledPlugins.outboundNotify.text.workflowWebhookUrl', fallback: 'Workflow webhook URL' }, description: { key: 'bundledPlugins.outboundNotify.text.useATeamsWorkflowWithTheWhen', fallback: 'Use a Teams Workflow with the When a Teams webhook request is received trigger and Anyone authentication. Link its URL as a Saved Secret.' }, schema: { type: 'string' }, secret: true },
    ] },
    'mattermost-settings': { version: 1, title: 'Mattermost', target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'mattermost-url', title: { key: 'bundledPlugins.outboundNotify.text.incomingWebhookUrl', fallback: 'Incoming webhook URL' }, description: { key: 'bundledPlugins.outboundNotify.text.createAnIncomingWebhookInMattermostIntegrations', fallback: 'Create an Incoming Webhook in Mattermost Integrations and link its URL as a Saved Secret.' }, schema: { type: 'string' }, secret: true },
    ] },
    'gotify-settings': { version: 1, title: 'Gotify', target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'gotify-url', title: { key: 'bundledPlugins.outboundNotify.text.serverUrl', fallback: 'Server URL' }, description: { key: 'bundledPlugins.outboundNotify.text.baseUrlOfYourGotifyServer', fallback: 'Base URL of your Gotify server.' }, schema: { type: 'string' } },
      { id: 'gotify-token', title: { key: 'bundledPlugins.outboundNotify.text.applicationToken', fallback: 'Application token' }, description: { key: 'bundledPlugins.outboundNotify.text.linkAGotifyApplicationTokenAsA', fallback: 'Link a Gotify application token as a Saved Secret.' }, schema: { type: 'string' }, secret: true },
    ] },
    'pushover-settings': { version: 1, title: 'Pushover', target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'pushover-token', title: { key: 'bundledPlugins.outboundNotify.text.applicationToken', fallback: 'Application token' }, schema: { type: 'string' }, secret: true },
      { id: 'pushover-user', title: { key: 'bundledPlugins.outboundNotify.text.userOrGroupKey', fallback: 'User or group key' }, schema: { type: 'string' }, secret: true },
    ] },
  },
  notificationChannels: {
    ntfy: { declaration: { title: 'ntfy', kind: 'plugin' }, sender: senders.ntfy },
    teams: { declaration: { title: { key: 'bundledPlugins.outboundNotify.text.teamsWorkflows', fallback: 'Teams Workflows' }, kind: 'plugin' }, sender: senders.teams },
    mattermost: { declaration: { title: 'Mattermost', kind: 'plugin' }, sender: senders.mattermost },
    gotify: { declaration: { title: 'Gotify', kind: 'plugin' }, sender: senders.gotify },
    pushover: { declaration: { title: 'Pushover', kind: 'plugin' }, sender: senders.pushover },
  },
});
export const { manifest: PLUGIN_MANIFEST, activate } = outboundNotifyPlugin;
export const manifest = PLUGIN_MANIFEST;
