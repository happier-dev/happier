/** Grant authority vocabularies; grant evaluation stays with apiTokenGrant. */
/** What a person can let a token do in the one Environment it is limited to. */
export const API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1 = ['deployments.deploy', 'deployments.rollback',
  'deployments.restart', 'deployments.backups.run'] as const;
export const DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 = 'deployment.version.answer' as const;
export const API_TOKEN_ENVIRONMENT_ACTION_IDS_V1 = [
    ...API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1, DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1, 'action.operations.get',
] as const;
/** What "Deploy from CI" gives unless the person adds more. */
export const API_TOKEN_CI_DEPLOY_ACTION_IDS_V1 = ['deployments.deploy', 'action.operations.get'] as const;
export const API_TOKEN_DISCOVERY_ACTION_IDS_V1 = ['action.spec.search', 'action.spec.get', 'action.options.resolve'] as const;
/** Lists of what Happier itself offers. They tell nothing about the Account. */
export const API_TOKEN_PRODUCT_CATALOG_ACTION_IDS_V1 = ['settings.list', 'workflow.starters.list', 'workflow.starters.resolve',
  'connectedServices.catalog.list', 'providers.gateways.choose'] as const;
export const API_TOKEN_APPROVAL_OBSERVATION_ACTION_IDS_V1 = ['approval.request.list', 'approval.request.get'] as const;
/** These reach computers besides the one they are sent to: each computer ID at the top of the input, and under the fields listed here. */
export const API_TOKEN_OTHER_COMPUTER_FIELDS_V1: ReadonlyMap<string, readonly string[]> = new Map([
  ['deployments.targets.link', []], ['deployments.targets.check', []], ['deployments.templates.instantiate', []], ['deployments.domains.add', []],
  ['deployments.environments.telemetry.set', []], ['deployments.environments.update', ['patch', 'ingress', 'savedHealthWatcherPin']],
  ['deployments.backups.configure', ['destinationSetup']],
  ['machines.services.adopt', []], ['machines.access.prepareKeys', []], ['machines.setup.updates.rollout', ['batches']],
  ['projects.service.relocate', ['currentTarget', 'selectedTarget']], ['projects.worker.copy.inspect', []],
  ['workspace.sync.relationship.create', []], ['workspace.sync.relationship.replace', []],
  ['workspace.sync.conflicts.list', []], ['workspace.sync.conflict.inspect', []],
  ['browser.profile.logins.import', []], ['review.import', ['machine']],
  ['providers.connections.create_contribution', ['gatewayPlacement']],
  ['launch_profiles.legacy.convert', ['reviewedMapping', 'connection', 'gatewayPlacement']],
  ['action.options.resolve', ['draftInput', 'consumer', 'executionTarget', 'target', 'targets', 'machine',
    'session', 'selectedSession', 'surface', 'owner', 'ref', 'capture', 'to']],
]);

/** Searches everything a computer indexed of the whole Account, unless its query stays in one Session. */
export const MEMORY_SEARCH_ACTION_ID_V1 = 'memory.search';
