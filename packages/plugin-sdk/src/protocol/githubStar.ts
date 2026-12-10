import * as canonical from '@happier-dev/protocol/plans/githubStarV1';

import type { ProtocolComposableSchema } from './protocolFacade.js';

type GithubStarSettledV1 = Readonly<{ status: 'starred' | 'web' | 'unknown' }>;
type GithubStarAccountV1 = Readonly<{ login: string; source: 'gh' | 'github' }>;
export type GithubStarResultV1 = GithubStarSettledV1 | (GithubStarAccountV1 & Readonly<{ status: 'account_changed' }>);
export type GithubStarStatusResultV1 = GithubStarSettledV1 | (GithubStarAccountV1 & Readonly<{ status: 'unstarred' }>);

export const GITHUB_STAR_ACTION_ID_V1 = canonical.GITHUB_STAR_ACTION_ID_V1;
export const GITHUB_STAR_STATUS_ACTION_ID_V1 = canonical.GITHUB_STAR_STATUS_ACTION_ID_V1;
export const GITHUB_STAR_CONTRIBUTION_IDS_V1 = canonical.GITHUB_STAR_CONTRIBUTION_IDS_V1;
export const GithubStarResultProtocolSchema: ProtocolComposableSchema<GithubStarResultV1> = canonical.GithubStarResultProtocolSchema;
export const GithubStarStatusResultProtocolSchema: ProtocolComposableSchema<GithubStarStatusResultV1> =
    canonical.GithubStarStatusResultProtocolSchema;
