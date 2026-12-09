export const COPILOT_NATIVE_HOME = Object.freeze({ environmentKey: 'COPILOT_HOME', defaultRelativePath: '.copilot' });

export const COPILOT_GITHUB_TOKEN_ENV_VAR = 'COPILOT_GITHUB_TOKEN' as const;
export const COPILOT_GITHUB_HOST_ENV_VAR = 'COPILOT_GH_HOST' as const;

export const COPILOT_AUTH_ENV_VARS = Object.freeze([
  COPILOT_GITHUB_TOKEN_ENV_VAR,
  'GH_TOKEN',
  'GITHUB_TOKEN',
] as const);
