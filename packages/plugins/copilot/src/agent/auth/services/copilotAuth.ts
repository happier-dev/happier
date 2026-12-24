export const COPILOT_NATIVE_HOME = Object.freeze({ environmentKey: 'COPILOT_HOME', defaultRelativePath: '.copilot' });

export const COPILOT_GITHUB_TOKEN_ENV_VAR = 'COPILOT_GITHUB_TOKEN' as const;
export const COPILOT_GITHUB_HOST_ENV_VAR = 'COPILOT_GH_HOST' as const;

export const COPILOT_AUTH_ENV_VARS = Object.freeze([
  COPILOT_GITHUB_TOKEN_ENV_VAR,
  'GH_TOKEN',
  'GITHUB_TOKEN',
] as const);

/** No token: `gh auth token` answers with it instead of the sign-in it keeps for this computer's user. */
export const COPILOT_NO_GITHUB_CLI_SIGN_IN = 'no-github-cli-sign-in' as const;
