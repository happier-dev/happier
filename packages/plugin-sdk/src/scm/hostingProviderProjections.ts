import { ScmHostingProviderKindSchema as canonicalScmHostingProviderKindSchema, resolveScmHostingProviderFollowupAllowedBaseUrl as canonicalResolveScmHostingProviderFollowupAllowedBaseUrl } from '@happier-dev/protocol/scm/pullRequests';

import { resolveScmHostingConnectedAccountPurposeV1 as canonicalResolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';

import type {
    HostingProviderContribution,
    ScmHostingProviderKind,
    ScmHostingProviderRef,
} from './hostingProvider.js';

/** Canonical Protocol values with SDK-local declaration contracts. */
export const ScmHostingProviderKindSchema: {
    parse(value: unknown): ScmHostingProviderKind;
    safeParse(value: unknown):
        | Readonly<{ success: true; data: ScmHostingProviderKind }>
        | Readonly<{ success: false; error: unknown }>;
} = canonicalScmHostingProviderKindSchema;

export const resolveScmHostingProviderFollowupAllowedBaseUrl: (input: Readonly<{
    provider: ScmHostingProviderRef;
    allowedBaseUrl: string;
}>) => string | null = canonicalResolveScmHostingProviderFollowupAllowedBaseUrl;

type HostingAccountService = NonNullable<HostingProviderContribution['authService']>;
type QualifiedHostingAccountService = Exclude<HostingAccountService, string>;

/** The declared hosting sign-in target, for example when opening Connected Accounts. */
export const resolveScmHostingConnectedAccountPurposeV1: (
    consumer: QualifiedHostingAccountService,
    authService: HostingAccountService,
) => Readonly<{
    purpose: Readonly<{ consumer: QualifiedHostingAccountService; purpose: string }>;
    serviceRefs: readonly QualifiedHostingAccountService[];
}> = canonicalResolveScmHostingConnectedAccountPurposeV1;
