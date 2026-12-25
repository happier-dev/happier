import openDiscussionMinimum from './open-discussion.minimum.json' with { type: 'json' };
import discussionThreadReplyMinimum from './discussion-thread-reply.minimum.json' with { type: 'json' };
import openStorageMinimum from './open-storage.minimum.json' with { type: 'json' };
import openStoreMinimum from './open-store.minimum.json' with { type: 'json' };
import openWorkflowsMinimum from './open-workflows.minimum.json' with { type: 'json' };
import openCommandPaletteMinimum from './open-command-palette.minimum.json' with { type: 'json' };
import { readFile } from 'node:fs/promises';
import { buildUsageJourney, usageJourneys } from './usage.mjs';
import providersMinimum from './providers.minimum.json' with { type: 'json' };
import providersIdleMinimum from './providersIdle.minimum.json' with { type: 'json' };
import providerEditorMinimum from './providerEditor.minimum.json' with { type: 'json' };
import providerOffersMinimum from './providerOffers.minimum.json' with { type: 'json' };
import providerModelContextWindowMinimum from './providerModelContextWindow.minimum.json' with { type: 'json' };
import newSessionBorrowedModelPickerMinimum from './newSessionBorrowedModelPicker.minimum.json' with { type: 'json' };
import connectedAccountsMinimum from './connectedAccounts.minimum.json' with { type: 'json' };
import pluginsSettingsMinimum from './pluginsSettings.minimum.json' with { type: 'json' };
import storeMinimum from './store.minimum.json' with { type: 'json' };
import channelsMinimum from './channels.minimum.json' with { type: 'json' };
import channelsSettingsMinimum from './channelsSettings.minimum.json' with { type: 'json' };
import channelsGitHubSetupMinimum from './channelsGitHubSetup.minimum.json' with { type: 'json' };
import externalSessionsBrowseMinimum from './externalSessionsBrowse.minimum.json' with { type: 'json' };
import externalSessionLinkMinimum from './externalSessionLink.minimum.json' with { type: 'json' };

import coldMinimum from './cold.minimum.json' with { type: 'json' };
import switchMinimum from './switch.minimum.json' with { type: 'json' };
import sessionBirthSmallMinimum from './sessionBirthSmall.minimum.json' with { type: 'json' };
import sessionBirthPopulatedMinimum from './sessionBirthPopulated.minimum.json' with { type: 'json' };
import workflowCreateMinimum from './workflowCreate.minimum.json' with { type: 'json' };
import dbwConsoleRunMinimum from './dbw-console-run.minimum.json' with { type: 'json' };
import dbwInsightsWorkerMinimum from './dbw-insights-worker.minimum.json' with { type: 'json' };
import dbwOpenDataMinimum from './dbw-open-data.minimum.json' with { type: 'json' };
import workflowExecuteMinimum from './workflowExecute.minimum.json' with { type: 'json' };
import machineMinimum from './machine.minimum.json' with { type: 'json' };
import machineProcessesMinimum from './machineProcesses.minimum.json' with { type: 'json' };
import machineServicesMinimum from './machineServices.minimum.json' with { type: 'json' };
import machineActivityMinimum from './machineActivity.minimum.json' with { type: 'json' };
import machineAddMinimum from './machineAdd.minimum.json' with { type: 'json' };
import deploymentsMinimum from './deployments.minimum.json' with { type: 'json' };
import deploymentSettingsMinimum from './deploymentSettings.minimum.json' with { type: 'json' };
import deploymentNewMinimum from './deploymentNew.minimum.json' with { type: 'json' };
import deploymentProjectMinimum from './deploymentProject.minimum.json' with { type: 'json' };
import deploymentEnvironmentMinimum from './deploymentEnvironment.minimum.json' with { type: 'json' };
import deploymentCreateMinimum from './deploymentCreate.minimum.json' with { type: 'json' };
import deploymentCloudCreateMinimum from './deploymentCloudCreate.minimum.json' with { type: 'json' };
import deploymentLifecycleMinimum from './deploymentLifecycle.minimum.json' with { type: 'json' };
import triageMinimum from './triage.minimum.json' with { type: 'json' };
import triageTasksMinimum from './triageTasks.minimum.json' with { type: 'json' };
import triageSearchMinimum from './triageSearch.minimum.json' with { type: 'json' };
import triageDetailMinimum from './triageDetail.minimum.json' with { type: 'json' };

const phases = (start, end) => ({ start, end });
const sessionBirth = (placement, fixture) => ({
  ...(fixture ? { core: true, fixture, browser: { operation: 'sessionBirth', explicit: true } } : {}),
  steps: [placement, 'submit the first input and join the accepted launch to the new Session',
    'observe first provider dispatch and the first committed reply for that input'],
  ade: { metric: 'A4-first-request', ...phases('startTapMs', 'firstProviderRequestMs') },
});
export const controlledIdleWindowMs = 300_000;
const route = (path, readiness) => ({ path, readiness });

// A Machine page otherwise reopens the tab this browser last remembered, so each flow names its tab.
const machineTab = tab => ({ path: '/machines/', option: 'machine', query: `?tab=${tab}`,
  readiness: `[data-testid="machine-page-tab-body.${tab}"]` });
const machineSubPage = (page, readiness) => ({ path: '/machines/', option: 'machine', query: `/${page}`, readiness });

const surfaceOpen = (metric, browser) => ({
  browser: { definition: true, ...browser },
  ade: { metric, ...phases('routeOpenStartMs', 'surfaceReadyMs') },
});

// Census and byte capture share the same browser window. Fixture collectors
// supply observations through the census projection when the journey crosses
// process boundaries or needs a provisioned resource.
export const journeys = Object.freeze({
  ...usageJourneys,
  cliStartup: { cli: { command: '--version' } },
  cliSessionStart: { cli: { command: '<agent> -- <agent arguments>' } },
  cliAuth: { cli: { command: 'auth login' } },
  cliDaemonStart: { cli: { command: 'daemon start' } },
  cold: { justification: coldMinimum, core: true, browser: { operation: 'cold', capturesAde: true },
    ade: { metric: 'A1-web-cold', ...phases('navigationStartMs', 'firstSessionRowPaintMs') } },
  coldEmpty: { browser: { operation: 'coldEmpty', explicit: true } },
  revisit: { browser: { operation: 'revisit', capturesAde: true },
    ade: { metric: 'home-warm-reload', ...phases('navigationStartMs', 'firstSessionRowPaintMs') } },
  idle60: { browser: { operation: 'idle60' } },
  settings: { core: true, browser: { definition: true } },
  settingsCold: { browser: { definition: true } },
  settingsChange: { browser: { definition: true } },
  settingsReadback: { browser: { definition: true } },
  accountSecurity: { core: true, browser: { definition: true } },
  accountSecurityCold: { browser: { definition: true } },
  webAccountEnrollment: {
    steps: ['create an Account from the signed-out web app', 'observe the first authenticated Home paint', 'observe enrollment committed on that Home'],
  },
  webRetainedAccountRestore: {
    steps: ['sign in with the recovery key from a released backup', 'observe enrollment on the same Account and Home', 'open a retained Session'],
  },
  cliRetainedAccountEnrollment: {
    steps: ['start the upgraded CLI with its retained recovery credential', 'observe the original Account and Home', 'verify durable Account enrollment and Machine readiness'],
  },
  terminalQrPairing: {
    steps: ['request terminal pairing on the same Home', 'approve the QR request from a separate signed-in device', 'observe the resulting authenticated terminal'],
  },
  directoryPairing: {
    steps: ['request terminal pairing through Account Directory', 'approve the request for the selected Home and Account', 'observe the resulting authenticated terminal'],
  },
  accountRecoveryRotation: {
    steps: ['rotate the Account recovery key', 'observe committed rotation in Account Security', 'verify retired-device refusal and re-pair with the current key'],
  },
  'A10-open': { browser: { definition: true } },
  A10: { browser: { definition: true, fixtureOverride: true } },
  D05: { browser: { definition: true, fixtureOverride: true } },
  'D05-revoke': { browser: { definition: true, fixtureOverride: true } },
  D06: { browser: { definition: true, fixtureOverride: true } },
  D07: { browser: { definition: true, fixtureOverride: true } },
  D08: { browser: { definition: true, fixtureOverride: true } },
  'D08-recovery': { browser: { definition: true, fixtureOverride: true } },
  machines: { core: true, browser: route('/machines', '[data-testid="machines.index.collection:stage"]') },
  machine: { justification: machineMinimum, browser: machineTab('overview') },
  machineProcesses: { justification: machineProcessesMinimum, browser: machineTab('processes') },
  machineServices: { justification: machineServicesMinimum, browser: machineTab('services') },
  machineUpdates: { browser: route('/machines/updates', '[data-testid="machines.updates.list"], [data-testid="machines.updates.empty"]') },
  machineActivity: { justification: machineActivityMinimum, browser: route('/machines/activity',
    '[data-testid="machines.activity.card"], [data-testid="machines.activity.empty"], [data-testid="machines.activity.partialEmpty"]') },
  machineAdd: { justification: machineAddMinimum, browser: route('/settings/machines/add', '[data-testid="settings.machines.draft.form"]') },
  machinePresets: { browser: route('/machines/presets', '[data-testid="machine-presets.empty"], [data-testid="machine-presets.table"]') },
  machineDoctor: { browser: machineSubPage('doctor', '[data-testid="machine-runtime-inventory-summary"]') },
  machineDetails: { browser: machineSubPage('details', '[data-testid="machine-detail-remove"]') },
  machineAlerts: { browser: machineSubPage('alerts', '[data-testid="machine-alerts-offline"]') },
  machineAgents: { browser: machineSubPage('agents', '[data-testid="machine-agents.add"], [data-testid="machine-agents.empty"], [data-testid="machine-agents.error"], [data-testid="machine-agents.offline"]') },
  machineRuns: { browser: machineSubPage('runs', '[data-testid="machine-runs-empty"], [data-testid="machine-runs-error"], [data-testid="execution-run-row-status"]') },
  machineTerminal: { browser: machineSubPage('terminal', '[data-testid="machine-terminal-effective-host"]') },
  machineConnection: { browser: machineSubPage('connection', '[data-testid="machine-direct-connection-item"]') },
  machineServiceAction: { steps: ['open Machine Services with enrolled daemon', 'run service status or action', 'observe daemon receipt and updated state'] },
  machineTerminalIo: { steps: ['open Machine Terminal with enrolled daemon', 'send terminal input and observe first I/O', 'reconnect terminal and verify continued I/O'] },
  machineGuardMutation: { steps: ['open Machine Guard on enrolled Machine', 'mutate Guard rule or schedule', 'observe persisted Guard state and scheduled work execution'] },
  notifications: { browser: route('/settings/notifications') },
  providers: {
    justification: providersMinimum,
    browser: route('/settings/providers', '[data-testid="settings-providers-screen"]'),
    steps: ['open Providers', 'observe the Account Provider list settle'],
    ade: { metric: 'providers-list-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  providersIdle: {
    justification: providersIdleMinimum,
    browser: { ...route('/settings/providers', '[data-testid="settings-providers-screen"]'), operation: 'idleVisible' },
    budget: { idleMs: controlledIdleWindowMs },
  },
  providerEditor: {
    justification: providerEditorMinimum,
    browser: { ...route('/settings/providers/', '[data-testid="settings-provider-authoring-name"]'),
      option: 'provider-connection', query: '?edit=1' },
    steps: ['open the saved Provider editor with the fixture model catalog available', 'observe the saved configuration'],
    ade: { metric: 'provider-editor-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  providerModelContextWindow: {
    justification: providerModelContextWindowMinimum,
    browser: { definition: true, fixtureOverride: true, measureAde: true, capturesAde: true },
    steps: ['open and refresh the fixture Provider catalog with a cold or warm owned daemon',
      'verify the exact model and its catalog context window in the Agent model manager'],
    ade: { metric: 'provider-model-context-window-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  connectedAccounts: {
    justification: connectedAccountsMinimum,
    browser: route('/settings/connected-services', [
      '[data-testid^="connected-services-account:"]',
      '[data-testid^="connected-services-pool:"]',
      '[data-testid^="team-credential-catalog-resource:"]',
      '[data-testid="connected-services-first-run"]',
      '[data-testid="connected-services-empty"]',
    ].join(', ')),
    steps: ['open Connected services', 'observe the populated index or its first-run state'],
    ade: { metric: 'connected-accounts-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  connectedAccountSetup: {
    browser: { definition: true, fixtureOverride: true },
    steps: ['open setup for the fixture service', 'complete the provider return', 'read the usable Connection', 'invoke a scoped MCP resource read using the Connection'],
    ade: { metric: 'connected-account-resource-ready', ...phases('setupStartMs', 'resourceReadMs') },
  },
  newSessionBorrowedModelPicker: {
    justification: newSessionBorrowedModelPickerMinimum,
    browser: { definition: true, fixtureOverride: true, measureAde: true, capturesAde: true },
    steps: ['open New Session for the fixture Agent', 'open its Model picker', 'observe the borrowed Team model offer'],
    ade: { metric: 'borrowed-model-picker-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  pluginsSettings: {
    justification: pluginsSettingsMinimum,
    browser: route('/settings/plugins', '[data-testid="settings.plugins.page"]'),
    steps: ['open Plugins settings', 'observe the installed and available Plugins page'],
    ade: { metric: 'plugins-settings-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  channelsGitHubSetup: {
    justification: channelsGitHubSetupMinimum,
    browser: { definition: true, measureAde: true, capturesAde: true },
    steps: ['open Connect in Connected Services', 'select GitHub and its GitHub App installation method',
      'observe the admitted installation and repository fields'],
    ade: { metric: 'channels-github-setup-admitted', ...phases('setupStartMs', 'fieldsVisibleMs') },
  },
  externalSessionsBrowse: {
    justification: externalSessionsBrowseMinimum,
    browser: { definition: true, fixtureOverride: true, measureAde: true, capturesAde: true },
    steps: ['open External Sessions Browse for the exact fixture Machine and Agent', 'observe the seeded candidate'],
    ade: { metric: 'external-session-browse-open', ...phases('navigationStartMs', 'readyAtMs') },
  },
  externalSessionLink: {
    justification: externalSessionLinkMinimum,
    browser: { definition: true, fixtureOverride: true, measureAde: true, capturesAde: true },
    steps: ['open populated External Sessions Browse for the fixture Machine', 'link or attach the selected owned candidate',
      'observe the linked transcript', 'continue in a replay fork and observe its first reply'],
    ade: { metric: 'external-session-continued', ...phases('startTapMs', 'firstReplyMs') },
  },
  store: { justification: storeMinimum, browser: route('/plugins') },
  projects: { browser: route('/projects') },
  inbox: { browser: route('/inbox') },
  'open-artifacts': surfaceOpen('open-artifacts'),
  'open-saved-secrets': surfaceOpen('open-saved-secrets'),
  'open-machine-guard': surfaceOpen('open-machine-guard', { fixtureOverride: true }),
  'open-workspace-sync': surfaceOpen('open-workspace-sync', { fixtureOverride: true }),
  'open-browser-surface': surfaceOpen('open-browser-surface', { fixtureOverride: true }),
  search: { browser: route('/search?q=message') },
  searchSeededSession: { browser: { definition: true, fixtureOverride: true } },
  newSession: { browser: route('/new') },
  newSessionDraftPickers: { browser: { definition: true, fixtureOverride: true } },
  qaFlow: { browser: { definition: true, fixtureOverride: true } },
  workflows: { browser: route('/workflows') },
  workflow: { browser: { path: '/workflows/', option: 'workflow' } },
  workflowEvents: { browser: route('/workflows/events') },
  workflowRuns: { browser: route('/workflows/runs') },
  workflowRun: { browser: { path: '/workflows/runs/', option: 'workflow-run' } },
  automations: { browser: route('/automations') },
  automation: { browser: { path: '/automations/', option: 'automation' } },
  channels: {
    justification: channelsMinimum,
    browser: { definition: true, fixtureOverride: true, measureAde: true, capturesAde: true },
    steps: ['open the seeded connection', 'open its conversation', 'observe its seeded messages'],
    ade: { metric: 'channels-conversation-hydrated', ...phases('navigationStartMs', 'messagesVisibleMs') },
  },
  channelsSettings: { justification: channelsSettingsMinimum, browser: route('/settings/plugins/happier.channels/connections') },
  triage: { justification: triageMinimum, browser: route('/plugins/happier.triage/triage', '[data-testid="triage-shell-list-region"]') },
  triageTasks: { justification: triageTasksMinimum, browser: route('/plugins/happier.triage/triage/tasks%2Cmine', '[data-testid="triage-shell-list-region"]') },
  triageSearch: { justification: triageSearchMinimum, browser: route('/plugins/happier.triage/triage/q%2CQA33', '[data-testid="triage-shell-list-region"]') },
  triageDetail: { justification: triageDetailMinimum, browser: { path: '/plugins/happier.triage/triage/', option: 'triage-entry', readiness: '[data-testid="triage-shell-detail-region"]' } },
  deployments: { justification: deploymentsMinimum, browser: route('/projects/deployments', '[data-testid="all-deployments"], [data-testid="all-deployments.empty"]') },
  deploymentSettings: { justification: deploymentSettingsMinimum, browser: route('/settings/deployments', '[data-testid="deployment-defaults.deploys"]') },
  deploymentNew: { justification: deploymentNewMinimum, browser: route('/deployments/new', '[data-testid="project-deployments.draft.header"]') },
  deploymentProject: { justification: deploymentProjectMinimum, browser: { path: '/deployments/', option: 'deployment-project',
    query: { serverId: 'deployment-server' },
    readiness: '[data-testid="project-deployments.project.header"], [data-testid="project-deployments.empty"]' } },
  deploymentEnvironment: { justification: deploymentEnvironmentMinimum, browser: { path: '/deployments/', option: 'deployment-project',
    query: { serverId: 'deployment-server', deploymentEnvironment: 'deployment-environment' },
    readiness: '[data-testid="project-deployments.environment.header"]' } },
  sessionShort: { browser: { operation: 'session', option: 'session-short', capturesAde: true },
    ade: { metric: 'session-short-cold-open', ...phases('navigationStartMs', 'sessionContentPaintedMs') } },
  session: { core: true, browser: { operation: 'session', option: 'session', capturesAde: true },
    ade: { metric: 'session-long-cold-open', ...phases('navigationStartMs', 'sessionContentPaintedMs') } },
  sessionReload: { browser: { operation: 'sessionReload', option: 'session' } },
  scrollBack: { browser: { operation: 'scrollBack', option: 'session' } },
  transcriptScrollOlder: { browser: { definition: true, fixtureOverride: true } },
  transcriptFindOlder: { browser: { definition: true, fixtureOverride: true } },
  sessionForkFromHeader: { browser: { definition: true, fixtureOverride: true } },
  switch: { justification: switchMinimum, core: true, browser: { operation: 'switch', option: 'session-2', capturesAde: true },
    ade: { metric: 'A11-warm-switch', ...phases('switchStartMs', 'sessionContentPaintedMs'),
      telemetry: 'ui.sessions.transcript.openToFirstPaint' } },
  sessionBirthSmall: { ...sessionBirth('select the enrolled Machine', 'small'), justification: sessionBirthSmallMinimum },
  sessionBirthPopulated: { ...sessionBirth('select the enrolled Machine', 'large'), justification: sessionBirthPopulatedMinimum },
  sessionBirthSandbox: sessionBirth('select and provision a new Sandbox'),
  sessionBirthCloudMachine: sessionBirth('select the enrolled cloud Machine'),
  sessionBirthTeamRunner: sessionBirth('select a Team Runner as a non-owner requester'),
  sessionBirthTemporaryComputer: sessionBirth('acquire a Temporary Computer'),
  sessionBirthCli: sessionBirth('launch a Session through the shipped provider command'),
  workflowCreate: { justification: workflowCreateMinimum, core: true, steps: ['create Workflow', 'read back saved Workflow'] },
  workflowExecute: { justification: workflowExecuteMinimum, core: true, steps: ['run saved Workflow', 'observe terminal run state'] },
  workflowApprovalControl: { steps: ['request approval or pause Workflow Run', 'approve or retry Workflow Run', 'observe durable terminal outcome'] },
  botTemplates: { browser: route('/plugins/bots') },
  automationEventTrigger: { steps: ['emit Automation Event trigger', 'observe Automation Run settlement'] },
  channelInboundDelivery: { steps: ['deliver inbound Channel message', 'observe Session delivery receipt'] },
  P02: {
    steps: [
      'open an editable Design fixture',
      'edit a layer and observe the committed change in live preview',
      'render the updated frame to PNG and observe the Artifact save receipt',
    ],
  },
  P02: {
    steps: [
      'open an editable Design fixture',
      'edit a layer and observe the committed change in live preview',
      'render the updated frame to PNG and observe the Artifact save receipt',
    ],
  },
  deploymentCreate: { justification: deploymentCreateMinimum, core: true,
    steps: ['create Deployment with enrolled Machine', 'build and install revision artifact with ingress', 'observe operational receipt and healthy HTTP from deployed revision'],
    ade: { metric: 'D02-deploy-own-server', ...phases('deployStartMs', 'servingHealthyMs') } },
  deploymentCloudCreate: { justification: deploymentCloudCreateMinimum,
    steps: ['provision cloud Deployment target and auth', 'build and publish revision through cloud worker', 'observe operational receipt and verified serving endpoint'],
    ade: { metric: 'D03-deploy-cloud', ...phases('deployStartMs', 'servingHealthyMs') } },
  deploymentLifecycle: { justification: deploymentLifecycleMinimum,
    steps: ['redeploy or roll back Deployment revision on target Environment', 'exercise backup/restore or monitoring health check', 'observe settled receipt and healthy serving recovery'],
    ade: { metric: 'D04-deploy-lifecycle', ...phases('lifecycleStartMs', 'servingHealthyMs') } },
  sandboxCreate: { core: true, steps: ['create a Sandbox through its provider', 'observe the ready receipt and run one inspect and exec on it',
    'remove the Sandbox and observe cleanup'] },
  machineEnroll: { steps: ['start Add This Computer from the signed-in app', 'approve the CLI request and install the daemon',
    'observe the daemon ready and the Machine row usable'] },
  managedMachineCreate: { steps: ['create a managed cloud Machine through its provider setup', 'observe provisioning and enrollment of that exact Machine',
    'observe its daemon ready and the Machine usable'] },
  teamRunnerLifecycle: { steps: ['install and enroll a Team Runner', 'observe its offer and availability count for a Team member',
    'admit work onto its capacity', 'retire the Runner through its lifecycle'] },
  machineEnrollmentVariants: { steps: ['enroll an existing host over SSH', 'enroll a hosted allocation and an external provider Machine',
    'wake a stopped managed Machine', 'observe Machine RPC and a usable runtime for each path'] },
  homeTeamsVisibilityPolicy: { browser: { definition: true, fixtureOverride: true } },
  publicPlansFixtureResponse: { browser: { definition: true, fixtureOverride: true } },
  sessionTerminalFirstOutput: { browser: { definition: true, fixtureOverride: true } },
  publicPlans: { steps: ['GET /v1/plans', 'observe published catalog'] },
  accountPlan: { steps: ['GET /v1/account/plan', 'observe current plan'] },
  accountPlanQuota: { browser: route('/settings/plan', '[data-testid="plan-quota"]'),
    steps: ['GET /v1/account/plan?includeQuota=1', 'observe current meters'] },
  accountPlanResetRedeem: { steps: ['POST /v1/account/plan/resets/redeem with a disposable reset token', 'observe updated meter'] },
  homeEconomicsPeriod: { browser: { path: '/settings/home/', option: 'server-id', query: '/economics',
    readiness: '[data-testid="home-economics-statement"], [data-testid="home-economics-empty"]' },
    steps: ['POST /v1/home/economics/period as Home owner', 'observe aggregate period'] },
  teamSeatAdmission: { steps: ['invite a member to a disposable Team', 'accept invitation', 'observe seated membership'] },
  teamSeatsRead: { browser: { definition: true, fixtureOverride: true },
    steps: ['open a disposable Team seat list', 'observe seated members, guests, and pending requests'] },
  teamSeatRequest: { steps: ['attempt a seated role for a disposable guest when Team seats are full', 'read pending seat request as Team admin'] },
  teamUsage: { browser: { definition: true, fixtureOverride: true },
    steps: ['POST /v1/teams/usage with teamId as Team admin', 'observe aggregate usage'] },
  providerOffers: { justification: providerOffersMinimum, browser: route('/settings/plan/funded', '[data-testid="plan-funding-screen"]'),
    steps: ['GET /v1/provider-offers', 'observe available offers'] },
  referralClaim: { steps: [
    'start an authenticated web plan checkout with a disposable affonso_referral cookie and a web return URL',
    'observe the first-touch affonso_referral in the test Polar checkout metadata',
  ] },
  homePlansPreview: { steps: ['read Home Plans Editor state', 'preview a change without applying it', 'observe account impact'] },
  homePlansEditorRead: { browser: { path: '/settings/home/', option: 'server-id', query: '/plans',
    readiness: '[data-testid="home-plans-editor"]' },
    steps: ['open Home Plans Editor as Home owner', 'observe the current editor state'] },
  homeBillingPeople: { browser: { definition: true, fixtureOverride: true },
    steps: ['list Home billing people as Home owner', 'open one person detail'] },
  homeBillingQueue: { browser: { path: '/settings/home/', option: 'server-id', query: '/billing',
    readiness: '[data-testid="home-billing-empty"], [data-testid="home-billing-footnote"]' },
    steps: ['list Home billing queue as Home owner', 'observe pending entries'] },
  homePlansEditor: { steps: ['read Home Plans Editor state', 'preview a change', 'apply it to a disposable Home'] },
  webhookAllowedSenders: { steps: ['open a disposable webhook endpoint Allowed senders panel', 'read routing policy', 'update allowed senders', 'observe saved policy'] },
  'open-discussion': { justification: openDiscussionMinimum, browser: { definition: true, fixtureOverride: true } },
  inboxApprovalReadback: { browser: { definition: true, fixtureOverride: true } },
  'discussion-thread-reply': { justification: discussionThreadReplyMinimum, browser: { definition: true, fixtureOverride: true } },
  'open-storage': { justification: openStorageMinimum, browser: { definition: true } },
  'open-store': { justification: openStoreMinimum, browser: { definition: true } },
  'open-workflows': { justification: openWorkflowsMinimum, browser: { definition: true } },
  'open-command-palette': { justification: openCommandPaletteMinimum, browser: { definition: true } },
  'dbw-open-data': { fixtureJustifications: dbwOpenDataMinimum, browser: { definition: true, fixtureOverride: true } },
  'dbw-console-run': { justification: dbwConsoleRunMinimum, browser: { definition: true, fixtureOverride: true } },
  'dbw-insights-worker': { fixtureJustifications: dbwInsightsWorkerMinimum, browser: { definition: true, fixtureOverride: true } },
  home: { browser: route('/') },
  turn: { browser: { operation: 'turn', option: 'session' } },
  stream: { browser: { operation: 'stream', option: 'session' } },
  stop: { browser: { operation: 'stop', option: 'session' } },
  sendAfterStop: { browser: { operation: 'sendAfterStop', option: 'session' } },
  idleVisible: { browser: { operation: 'idleVisible' }, budget: { idleMs: controlledIdleWindowMs } },
  idleHidden: { browser: { operation: 'idleHidden' } },
  resume: { browser: { operation: 'resume' } },
});

export function registeredBudgets(fixture, names, { allowUnbudgeted = false } = {}) {
  if (!Array.isArray(names) || (!allowUnbudgeted && !names.length) || new Set(names).size !== names.length) {
    throw new Error('Select distinct journeys for a registered budget');
  }
  const entries = [];
  for (const name of names) {
    const journey = Object.hasOwn(journeys, name) ? journeys[name] : undefined;
    if (journey?.fixtureBudgets) {
      if (!Object.hasOwn(journey.fixtureBudgets, fixture)) {
        throw new Error(`Journey ${name} requires a measured fixture: ${Object.keys(journey.fixtureBudgets).join(', ')}`);
      }
      entries.push([name, journey.fixtureBudgets[fixture]]);
    } else if (journey?.budget) {
      entries.push([name, journey.budget]);
    } else if (!allowUnbudgeted) {
      throw new Error('No registered journey budget for ' + name);
    }
  }
  return { bed: fixture, flows: Object.fromEntries(entries) };
}

export const browserJourneyNames = Object.keys(journeys).filter(name => journeys[name].browser);

/** The route a browser journey opens, or null when its required option was not supplied. */
export function browserJourneyPath(browser, options) {
  if (!browser?.path) return null;
  if (!browser.option) return browser.path;
  const value = options[browser.option];
  if (!value) return null;
  if (typeof browser.query === 'string') return browser.path + encodeURIComponent(value) + browser.query;
  if (browser.query && typeof browser.query === 'object') {
    const params = new URLSearchParams();
    for (const [param, option] of Object.entries(browser.query)) {
      if (!options[option]) return null;
      params.set(param, options[option]);
    }
    return browser.path + encodeURIComponent(value) + '?' + params.toString();
  }
  return browser.path + encodeURIComponent(value);
}

export function adeMetric(metric) {
  return Object.values(journeys).find(journey => journey.ade?.metric === metric)?.ade;
}

export async function readJourneyDefinition(id, override) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) throw new Error('Invalid journey id');
  if (Object.hasOwn(usageJourneys, id) && !override) throw new Error('Bind the populated Usage fixture with --journey');
  const definition = JSON.parse(await readFile(override ?? new URL(`${id}.json`, import.meta.url), 'utf8'));
  if (definition.id !== id) throw new Error('Journey id does not match definition');
  if (Object.hasOwn(usageJourneys, id)) return buildUsageJourney(id, definition.fixture);
  return definition;
}

// Existing CI execution cases and their capture policies. Their executable
// steps remain in the corresponding journey definitions in this directory.
export const validationJourneys = [
  { journey: 'J1', cache: 'cold', timing: true, question: 'How much work is required to restore into a populated Home?' },
  { journey: 'J1', cache: 'warm', timing: true, pr: true, question: 'Does an authenticated Home reload perform more work?' },
  { journey: 'J13', cache: 'warm', question: 'Does a settled Home create work with no named consumer?' },
  { journey: 'J4-stream', cache: 'warm', pr: true, countRepeats: 2, question: 'Does another Session streaming invalidate unrelated mounted content?' },
  { journey: 'J5', cache: 'warm', question: 'How much work is required to open New Session?' },
  { journey: 'J14', cache: 'warm', question: 'Does one approval settle its exact Inbox item?' },
  { journey: 'Stop', cache: 'warm', question: 'Does Stop reach and settle the actual Session lifecycle owner?' },
];
