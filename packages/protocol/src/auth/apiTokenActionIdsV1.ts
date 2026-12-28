/** Grant authority vocabularies; grant evaluation stays with apiTokenGrant. */
/** What a person can let a token do in the one Environment it is limited to. */
export const API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1 = ['deployments.deploy', 'deployments.rollback',
  'deployments.restart', 'deployments.backups.run'] as const;
export const API_TOKEN_ENVIRONMENT_ACTION_IDS_V1 = [...API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1, 'action.operations.get'] as const;
/** What "Deploy from CI" gives unless the person adds more. */
export const API_TOKEN_CI_DEPLOY_ACTION_IDS_V1 = ['deployments.deploy', 'action.operations.get'] as const;
export const API_TOKEN_DISCOVERY_ACTION_IDS_V1 = ['action.spec.search', 'action.spec.get', 'action.options.resolve'] as const;
/** Lists of what Happier itself offers. They tell nothing about the Account. */
export const API_TOKEN_PRODUCT_CATALOG_ACTION_IDS_V1 = ['settings.list', 'workflow.starters.list', 'workflow.starters.resolve',
  'connectedServices.catalog.list', 'providers.gateways.choose'] as const;
export const API_TOKEN_APPROVAL_OBSERVATION_ACTION_IDS_V1 = ['approval.request.list', 'approval.request.get'] as const;
