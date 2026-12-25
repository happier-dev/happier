import {
  defineProtocolObject, defineProtocolString, GITHUB_STAR_ACTION_ID_V1, GITHUB_STAR_STATUS_ACTION_ID_V1, GITHUB_STAR_CONTRIBUTION_IDS_V1,
  GithubStarResultProtocolSchema, GithubStarStatusResultProtocolSchema,
} from '@happier-dev/plugin-sdk/protocol';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../observations/githubProviderContracts.js';

const common = {
  placementBindings: [],
  hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
} as const;

export const GITHUB_STAR_ACTIONS_V1 = {
  [GITHUB_STAR_CONTRIBUTION_IDS_V1[GITHUB_STAR_STATUS_ACTION_ID_V1]]: {
    ...common,
    title: { key: 'plugins.scmGithub.text.getHappiersGithubStarStatus', fallback: 'Get Happier’s GitHub star status' },
    surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'],
    dangerLevel: 'safe',
    readOnly: true, returnsContent: 'none',
    inputSchema: defineProtocolObject({}, { policy: 'closed' }),
    resultSchema: GithubStarStatusResultProtocolSchema,
    run: async (_input: JsonValue, context: PluginInvocationContext) =>
      (await import('./stars.js')).readGithubStarStatus(context),
  },
  [GITHUB_STAR_CONTRIBUTION_IDS_V1[GITHUB_STAR_ACTION_ID_V1]]: {
    ...common,
    title: { key: 'plugins.scmGithub.text.starHappierOnGithub', fallback: 'Star Happier on GitHub' },
    surfaces: ['ui', 'plugin'],
    personOnly: true,
    dangerLevel: 'writesRemote',
    confirmation: { title: { key: 'plugins.scmGithub.text.starHappierOnGithubQuestion', fallback: 'Star Happier on GitHub?' }, body: { key: 'plugins.scmGithub.text.starTheHappierRepositoryWithTheSelected', fallback: 'Star the Happier repository with the selected GitHub account.' }, confirmLabel: { key: 'plugins.scmGithub.text.starHappier', fallback: 'Star Happier' } },
    confirmationWhen: { presentUserUi: false },
    inputSchema: defineProtocolObject({ expectedLogin: defineProtocolString() }, { policy: 'closed' }),
    resultSchema: GithubStarResultProtocolSchema,
    run: async (input: { expectedLogin: string }, context: PluginInvocationContext) =>
      (await import('./stars.js')).starHappierOnGithub(input.expectedLogin, context),
  },
} as const;
