type LocaleCopyShape<T> = T extends string ? string : T extends (...args: infer Args) => infer Result ? (...args: Args) => Result : T extends object ? { [Key in keyof T]: LocaleCopyShape<T[Key]> } : T;
import type { SupportedLanguage } from '../_all';


declare const githubAccessWords: Record<"ca" | "de" | "es" | "fr" | "it" | "ja" | "pl" | "pt" | "ru" | "zhHans" | "zhHant", LocaleCopyShape<typeof githubAccessWordsEnglish.en>>;
declare const oidcEditorWords: Record<"ca" | "de" | "es" | "fr" | "it" | "ja" | "pl" | "pt" | "ru" | "zhHans" | "zhHant", LocaleCopyShape<typeof oidcEditorWordsEnglish.en>>;



export type IdentityAdministrationLanguage = Exclude<SupportedLanguage, 'zh-Hans' | 'zh-Hant'> | 'zhHans' | 'zhHant';



export type Words = LocaleCopyShape<typeof providerWords> & Readonly<{
    title: string;
    subtitle: string;
    homeConnections: string;
    homeWorkosAdd: string;
    homeWorkosCompanyName: string;
    homeWorkosChooseDetail: string;
    homeWorkosPurpose: string;
    homeWorkosEnableDetail: string;
    homeWorkosOffboarding: string;
    homeWorkosPlatformRequired: string;
    homeTeamsUsingIt: string;
    homeTeamsUsingItNone: string;
    workosRequiredForTeamWork: string;
    workosTeamPolicyHint: string;
    workosLifecycleFootnote: string;
    add: string;
    empty: string;
    unreadable: string;
    /** A section's read failed: what could not be read, never a change that did not go through. */
    companySignInReadFailed: string;
    githubAppsReadFailed: string;
    active: string;
    disabled: string;
    needsTest: string;
    tested: string;
    staleTest: string;
    configuration: string;
    issuer: string;
    clientId: string;
    clientSecret: string;
    secretSet: string;
    secretNotSet: string;
    secretNeedsAttention: string;
    secretRepair: string;
    secretRetain: string;
    scopes: string;
    loginClaim: string;
    emailClaim: string;
    groupsClaim: string;
    fetchUserInfo: string;
    advanced: string;
    hideAdvanced: string;
    actions: string;
    test: string;
    testing: string;
    validate: string;
    validating: string;
    validated: string;
    edit: string;
    save: string;
    saving: string;
    enable: string;
    disable: string;
    remove: string;
    createTitle: string;
    editTitle: string;
    displayName: string;
    required: string;
    invalidIssuer: string;
    secretRequired: string;
    error: string;
    errorForbidden: string;
    errorConflict: string;
    errorMissing: string;
    errorInUse: string;
    errorProviderUnavailable: string;
    errorRateLimited: string;
    errorInvalid: string;
    errorImmutable: string;
    accounts: string;
    connections: string;
    directoryGroups: string;
    searchGroups: string;
    mapCreate: string;
    mapExisting: string;
    mapAfterEnable: string;
    mappedTo: string;
    mappedGroupNotVisible: string;
    unmapped: string;
    chooseGroup: string;
    loadMore: string;
    removeMapping: string;
    errorAuthenticationRequired: string;
    errorPolicyUnavailable: string;
    errorPolicyInUse: string;
    errorNotAllowed: string;
    errorNeedsAttention: string;
    /** `Sync now` refused because the source is paused; its recovery is Resume. */
    errorSyncPaused: string;
    alternateLogins: string;
    recoveryAuthenticationPolicy: string;
    recoveryAlternateLogin: string;
    recoveryDirectory: string;
    recoveryGroupMappings: string;
    recoveryTeamAuthentication: string;
    callbackUrl: string;
    callbackUrlHint: string;
    workosSetupSso: string;
    workosSetupDirectory: string;
    workosCheckSetup: string;
    workosChooseConnection: string;
    workosPortalConfirmBody: string;
    workosDirectoryPortalConfirmBody: string;
    workosSetupSection: string;
    workosSetupFooter: string;
    workosStepPortalDetail: string;
    workosStepPortalDone: string;
    workosStepPortalDoneDetail: string;
    workosOpenPortal: string;
    workosOpenPortalAgain: string;
    workosNothingCreatedYet: string;
    workosPortalProviderUnavailable: string;
    workosStepChooseDetail: string;
    workosStepChooseDone: string;
    workosFindConnections: string;
    workosUseConnection: (params: { name: string }) => string;
    workosCandidateDraft: string;
    workosStepTestDetail: string;
    workosTestPassed: string;
    workosTestAgain: string;
    workosStepEnable: string;
    workosStepEnableDetail: string;
    workosTurnOn: string;
    workosConnectionSection: string;
    workosConnectionRow: string;
    workosConnectionNotChosen: string;
    workosChange: string;
    errorWorkosPlatformUnavailable: string;
    errorSetupRequired: string;
    errorKeysOtherDevice: string;
    errorWorkosLinkRequired: string;
    workosPortalLinkLost: string;
    workosDirectoryHomeOnly: string;
    removalPendingWorkos: string;
    errorWorkosNotSaved: string;
    errorKeyServiceRefused: string;
    errorKeyServiceNotConnected: string;
    errorRefreshTokenStorage: string;
    githubKeysMissing: (params: { fields: string }) => string;
    githubKeysReplace: string;
    githubKeyMismatch: string;
    githubAppChanged: string;
    githubSetupUnfinished: string;
    githubVerificationReturnExpired: string;
    githubCallbackHint: string;
    githubOpenAgain: string;
    githubOpenAgainHint: string;
    githubStartAgain: string;
    removeTitle: (params: { name: string }) => string;
    removeBody: (params: { name: string }) => string;
    removeBlocked: (params: { accounts: number; connections: number }) => string;
    disableTitle: (params: { name: string }) => string;
    disableBody: (params: { name: string }) => string;
    githubRemoveInstallationTitle: (params: { name: string }) => string;
    githubRemoveInstallationBody: (params: { name: string }) => string;
    removalPending: string;
    removeBlockedTitle: (params: { name: string }) => string;
    removeImpactPeople: (params: { count: number }) => string;
    removeImpactNobody: string;
    removeImpactKept: string;
    removeBlockedAlternateLogins: (params: { count: number }) => string;
    removeBlockedDirectories: (params: { count: number }) => string;
    removeBlockedGroups: (params: { count: number }) => string;
}>;



export type GitHubAccessWords = Readonly<{
    githubCurrentAccess: string;
    githubCurrentAccessSubtitle: string;
    githubCurrentAccessEmpty: string;
    githubSetupAccess: string;
    githubSetupAccessSubtitle: string;
    githubRemoveInstallationFor: (params: { name: string }) => string;
}>;



export type OidcEditorWords = Readonly<{
    oidcPreviousCredentialWithdrawalUnconfirmed: string;
    oidcSecretAgainForRules: string;
    oidcSecretAgainForSettings: string;
    oidcCallbackAfterIssuer: string;
    oidcValidateNext: string;
    oidcSecretServiceMissing: string;
    oidcSecretServiceMissingHint: string;
    clientAuthenticationMethod: string;
    clientSecretPost: string;
    clientSecretBasic: string;
    storeRefreshToken: string;
    buttonColor: string;
    iconHint: string;
    allowRulesHint: string;
    brandingHint: string;
    invalidScopes: string;
    refreshFailed: string;
    refreshFailedHint: string;
    oidcValidationUnavailable: string;
    oidcConfigurationUnreadable: string;
    oidcEndpointForbidden: string;
    oidcIssuerMismatch: string;
    oidcClientAuthenticationFailed: string;
    oidcDiscoveryFailed: string;
}>;



const providerWords = {
    workos: 'WorkOS',
    providerOidc: 'OpenID Connect',
    providerWorkosSso: 'WorkOS SSO',
    providerGitHub: 'GitHub',
    workosStrategySaml: 'SAML',
    workosStrategyOidc: 'OpenID Connect',
    workosStrategyOther: 'Other sign-in strategy',
    workosStatusUnknown: 'Status unavailable',
    githubApps: 'GitHub Apps',
    githubAppsSubtitle: 'Home-owned GitHub Apps and their verified organization installations.',
    githubAppsEmpty: 'No GitHub Apps configured',
    githubAppAdd: 'Add GitHub App',
    githubAppCreateTitle: 'Add GitHub App',
    githubAppEditTitle: 'Edit GitHub App',
    githubHost: 'GitHub host',
    githubAppId: 'GitHub App ID',
    githubClientId: 'Client ID',
    githubAppSlug: 'App slug',
    githubOwnerLogin: 'Owner login',
    githubPrivateKey: 'Private key',
    githubWebhookSecret: 'Webhook secret',
    githubSecretsRetain: 'Leave secret fields blank to keep their current values.',
    githubInstallations: 'Organization installations',
    githubInstallationsEmpty: 'No verified installations',
    githubAllRepositories: 'All repositories',
    githubSelectedRepositories: 'Selected repositories',
    githubConsumers: 'Use this App',
    githubConsumersSubtitle: 'Sign-in and directory sync are configured separately after the installation is verified.',
    teamConsumers: 'Team consumers',
    teamConsumersSubtitle: 'Each Team binding enables only the identity or directory facet shown here.',
    githubRequiredAccess: 'Required access',
    githubRequiredAccessSubtitle: 'What the Teams using this App need GitHub to grant. Change the App on GitHub, then verify the installation again.',
    githubRequiredAccessSatisfied: 'This installation already grants everything its Teams need.',
    githubRequiredPermission: ({ level }: { level: string }) => `Permission, ${level}`,
    githubRequiredEvent: 'Webhook event',
    githubRequirementGranted: 'Granted',
    githubRequirementMissing: 'Missing',
    githubFacetSignIn: 'Sign in with GitHub',
    githubFacetSignInSubtitle: 'Choose this installation from the identity connections managed by its owner.',
    githubFacetDirectory: 'Directory sync',
    githubFacetDirectorySubtitle: 'Create a directory source from this verified installation.',
    githubFacetConfigure: 'Configure separately',
    githubVerifyInstallation: 'Verify installation',
    githubInstallationId: 'GitHub installation ID',
    githubOrganizationId: 'GitHub organization ID',
    githubOpeningVerification: 'Opening GitHub verification…',
    githubRemoveInstallation: 'Remove installation',
    githubInstallationInUse: 'This installation is still used by an identity connection or directory source.',
    githubDraft: 'Draft',
    githubVerified: 'Verified',
    githubNeedsAttention: 'Needs attention',
    githubRequired: 'Complete the required GitHub App fields.',
    githubInstallationIdRequired: 'Enter the GitHub installation ID as a number.',
    githubOrganizationIdRequired: 'Enter the GitHub organization ID as a number.',
    githubInstallationIdsRequired: 'Enter the GitHub installation ID and organization ID as numbers.',
    githubInstallOnGitHub: 'Install on GitHub',
    githubInstallOnGitHubHint: 'Choose the organization and repositories there, then verify the installation here.',
    githubVerifyInstallationHint: 'When you install an App set up with GitHub, GitHub brings you back here to verify it. To verify another installation, its ID is the number at the end of its settings URL on GitHub, and the organization ID is the \u201cid\u201d at api.github.com/orgs/<organization>.',
    githubVerificationOpened: 'Continue on GitHub. You\u2019ll come back here once the installation is verified.',
    githubManifestCreatedTitle: 'GitHub App created',
    githubManifestCreatedElsewhere: 'Find it under GitHub Apps in the Home or Team settings where you started the setup, and install it on an organization from there.',
    githubInstallationVerifiedTitle: 'Installation verified',
    githubInstallationVerifiedElsewhere: 'GitHub confirmed the installation and the Home saved it. Find the App under GitHub Apps in the Home or Team settings where you started the verification.',
    githubEnterpriseOriginNotApproved: 'This GitHub Enterprise host is not approved by this Home. Your changes are kept here. Open Home Policies, approve the exact HTTPS origin, then return and try again.',
    githubManifestSetup: 'Set up with GitHub',
    githubManifestSetupSubtitle: 'Create and register the App in GitHub, then return here automatically.',
    githubAppName: 'App name',
    githubOrganizationOwner: 'Create for an organization',
    githubOrganizationLogin: 'Organization login',
    githubOpeningSetup: 'Opening GitHub setup…',
    githubManualSetup: 'Manual configuration',
    eligibleProviders: 'Add connection',
    providerOwnerHome: 'Managed by Home',
    providerOwnerTeam: 'Managed by Team',
    providerUnavailable: 'Unavailable',
    providerContactAdmin: 'Contact a Home administrator',
    settingsChangedElsewhere: 'This connection changed on the Home while you were editing. Your changes are kept — review them, then save again.',
    groupsAny: 'Any of these Groups',
    groupsAll: 'All of these Groups',
    diagnosticsTitle: 'Last test result',
    diagnosticsSubject: 'Subject',
    diagnosticsPresent: 'Present',
    diagnosticsMissing: 'Missing',
    diagnosticsLogin: 'Sign-in name',
    diagnosticsEmail: 'Email address',
    diagnosticsProvided: 'Provided',
    diagnosticsNotProvided: 'Not provided',
    diagnosticsEmailVerified: 'Provided and verified',
    diagnosticsEmailUnverified: 'Provided, not verified',
    diagnosticsGroups: 'Groups claim',
    diagnosticsGroupsCount: ({ count }: { count: number }) => `${count} received`,
    diagnosticsGroupsIncomplete: 'Incomplete',
    diagnosticsEligibility: 'Eligibility',
    diagnosticsEligible: 'Eligible',
    diagnosticsIneligible: 'Not eligible',
    diagnosticsNoRules: 'No restrictions configured',
    diagnosticsRuleUsers: 'Allowed users',
    diagnosticsRuleEmailDomains: 'Allowed email domains',
    diagnosticsRuleMatched: 'Matched',
    diagnosticsRuleUnmatched: 'Not matched',
    diagnosticsMappedGroups: 'Mapped Team Groups',
    diagnosticsMappedGroupsEmpty: 'No mapping matched',
    diagnosticsMappedGroupsUnavailable: 'Not evaluated',
    diagnosticsFooter: 'Nothing was changed by this test. No Account, membership, or Group was written.',
};



export function build(w: Words, github: typeof githubAccessWords[keyof typeof githubAccessWords], oidc: typeof oidcEditorWords[keyof typeof oidcEditorWords]) {
    return {
        identityAdministration: {
            ...w,
            ...github,
            ...oidc,
        },
    };
}



export const en: Words = {
    ...providerWords,
    mappedGroupNotVisible: "a Group you can’t see",
    homeWorkosAdd: "Company sign-in via WorkOS",
    homeWorkosCompanyName: "Company name",
    homeWorkosChooseDetail: "Choose the WorkOS connection people sign in to this Home with.",
    homeWorkosPurpose: "People in your company can sign in to this Home with their work account.",
    homeWorkosEnableDetail: "People can then sign in to this Home with their company account.",
    homeWorkosOffboarding: "SSO alone does not remove people who leave your company.",
    homeWorkosPlatformRequired: "Set up WorkOS in Sign-in platforms first.",
    homeTeamsUsingIt: "Teams using it",
    homeTeamsUsingItNone: "No Team accepts it yet",
    workosRequiredForTeamWork: 'Required for Team work',
    workosTeamPolicyHint: 'Change accepted sign-in methods under How members sign in.',
    workosLifecycleFootnote: 'Turning it off stops sign-in through it until you turn it back on. Removing deletes the connection from this Home; the WorkOS organization stays.',
    title: 'Company sign-in', subtitle: 'Home-owned sign-in connections available to Teams.', homeConnections: 'Company sign-in', add: 'Add connection', empty: "No company sign-in yet", unreadable: 'Some provider records could not be read.', companySignInReadFailed: 'Couldn’t read company sign-in', githubAppsReadFailed: 'Couldn’t read GitHub Apps', active: 'Active', disabled: 'Disabled', needsTest: 'Test required', tested: 'Tested', staleTest: 'Retest required', configuration: 'Configuration', issuer: 'Issuer URL', clientId: 'Client ID', clientSecret: 'Client secret', secretSet: 'Set', secretNotSet: 'Not set', secretNeedsAttention: 'Needs attention', secretRepair: 'Replace the client secret to repair this connection.', secretRetain: 'Leave blank to keep the current secret.', scopes: 'Scopes', loginClaim: 'Login claim', emailClaim: 'Email claim', groupsClaim: 'Groups claim', fetchUserInfo: 'Fetch UserInfo', advanced: 'Show advanced settings', hideAdvanced: 'Hide advanced settings', actions: 'Actions', test: 'Test sign-in', testing: 'Opening sign-in test…', validate: 'Validate configuration', validating: 'Validating configuration…', validated: 'Configuration valid', edit: 'Edit connection', save: 'Save connection', saving: 'Saving…', enable: 'Enable connection', disable: 'Disable connection', remove: 'Remove connection', createTitle: 'Add identity provider', editTitle: 'Edit identity provider', displayName: 'Name', required: 'Complete the required fields.', invalidIssuer: 'Enter a valid HTTPS issuer URL.', secretRequired: 'Enter a client secret.', error: 'That did not go through. Nothing was changed.', errorForbidden: 'You no longer have permission for this. Nothing was changed.', errorConflict: 'Someone else changed this first. Your edits are kept — reload, then try again.', errorMissing: 'This no longer exists. Someone else may have removed it.', errorInUse: 'Something still depends on this. Remove those first.', errorProviderUnavailable: 'The identity service did not respond. Nothing was changed.', errorRateLimited: 'The provider asked us to wait before trying again.', errorInvalid: 'The Home rejected these values. Check the configuration and try again.', errorImmutable: 'This value is fixed once the record is in use. Create a new one instead.', accounts: 'Affected Accounts', connections: 'Team connections', directoryGroups: 'Directory Groups', searchGroups: 'Search directory Groups', mapCreate: 'Create and manage a Team Group', mapExisting: 'Map to an existing Team Group', mappedTo: 'Mapped to', unmapped: 'Not mapped', chooseGroup: 'Choose a Team Group', loadMore: 'Load more Groups', removeMapping: 'Remove Group mapping', errorAuthenticationRequired: 'Sign in to this Team again, then retry. Nothing was changed.', errorPolicyUnavailable: 'The Team\u2019s authentication policy cannot be evaluated right now. Nothing was changed.', errorPolicyInUse: 'The Team\u2019s authentication policy still depends on this connection.', errorNotAllowed: 'This Home does not let Teams configure this. Nothing was changed.', errorNeedsAttention: 'Directory sync needs attention. Run a full sync.', errorSyncPaused: 'This source is paused. Resume sync to start a fresh full sync.', alternateLogins: 'Accounts needing another way to sign in', recoveryAuthenticationPolicy: 'Open Team authentication', recoveryAlternateLogin: 'Give those Accounts another way to sign in first', recoveryDirectory: 'Open Directory', recoveryGroupMappings: 'Open Group mappings', recoveryTeamAuthentication: 'Sign in again', callbackUrl: 'Callback URL', callbackUrlHint: 'Register this URL with your identity provider.',
    mapAfterEnable: 'Enable the connection first.',
    workosSetupSso: 'Open the WorkOS Admin Portal',
    workosSetupDirectory: 'Set up WorkOS Directory Sync',
    workosCheckSetup: 'Check WorkOS setup',
    workosChooseConnection: 'Choose the connection',
    workosPortalConfirmBody: 'You\u2019ll finish setup in WorkOS, then come back here to choose the connection.',
    workosDirectoryPortalConfirmBody: 'You\u2019ll finish setup in WorkOS, then come back here to choose the directory.',
    workosSetupSection: 'Set up',
    workosSetupFooter: 'You can leave and come back: setup continues from the step it reached.',
    workosStepPortalDetail: 'Connect your identity provider there. When you come back, setup continues here.',
    workosStepPortalDone: 'Admin Portal',
    workosStepPortalDoneDetail: 'Your organization is linked.',
    workosOpenPortal: 'Open portal',
    workosOpenPortalAgain: 'Open again',
    workosNothingCreatedYet: "Open portal saves the connection first. You can finish setup later.",
    workosPortalProviderUnavailable: "WorkOS didn’t respond. Your connection was saved.",
    workosStepChooseDetail: 'Pick which WorkOS connection signs members in.',
    workosStepChooseDone: 'Connection',
    workosFindConnections: 'Find connections',
    workosUseConnection: ({ name }: { name: string }) => `Use ${name}`,
    workosCandidateDraft: 'A draft in WorkOS. Finish it there first.',
    workosStepTestDetail: 'Sign in once yourself. Nothing is saved to anyone\u2019s account.',
    workosTestPassed: 'Your test sign-in worked.',
    workosTestAgain: 'Test again',
    workosStepEnable: 'Turn it on',
    workosStepEnableDetail: 'Members can then sign in with it. To require it, choose it under How members sign in.',
    workosTurnOn: 'Turn on',
    workosConnectionSection: 'Connection',
    workosConnectionRow: 'WorkOS connection',
    workosConnectionNotChosen: 'Not chosen yet',
    workosChange: 'Change',
    errorWorkosPlatformUnavailable: 'WorkOS isn\u2019t set up on this Home yet.',
    errorKeysOtherDevice: "This device can’t confirm this change for your account, so nothing was changed. Use the Happier app on your computer or phone. If another administrator set this up, ask them to make the change.",
    errorWorkosLinkRequired: "WorkOS already has an organization for this, but it isn’t linked to this connection. Check it in WorkOS. If nobody uses it, delete it there, then try again.",
    workosPortalLinkLost: "This setup link only opens where it was requested. Open the portal again to get a new one.",
    workosDirectoryHomeOnly: "This directory belongs to the Home’s WorkOS organization. Ask a Home administrator to connect it.",
    removalPendingWorkos: "Sign-in through it is turned off, but the connection still exists in WorkOS. Check WorkOS under Sign-in platforms, then remove the connection again.",
    errorWorkosNotSaved: "WorkOS wasn’t saved. Check the client ID, that the API key works in WorkOS, and that you opened this Home at its usual address. Then save again.",
    errorKeyServiceRefused: "The service that keeps these keys didn’t accept the change. Try again in a few minutes.",
    errorKeyServiceNotConnected: "This Home isn’t connected to the service that keeps these keys. Ask the Home’s administrator to connect it.",
    errorRefreshTokenStorage: "This Home doesn’t store refresh tokens. Turn off “Store refresh token” and save again.",
    githubKeysMissing: ({ fields }: { fields: string }) => `Also enter: ${fields}. The keys of an App are replaced together.`,
    githubKeysReplace: "New keys replace the old ones as soon as you save, even while the change waits for approval. After a leak, also delete the old key on GitHub.",
    githubKeyMismatch: "GitHub doesn’t accept this key for this App. Check the App ID and use a private key made for that App.",
    githubAppChanged: "The GitHub address or App ID no longer matches the saved App, so its keys weren’t replaced. Check both, or remove the App and add it again.",
    githubVerificationReturnExpired: "This return from GitHub expired or was already used. Open the App under GitHub Apps and choose Verify installation.",
    githubSetupUnfinished: "Happier couldn’t finish the setup with what GitHub sent back. If the App is already on GitHub, delete it there, then start again.",
    githubCallbackHint: "Enter this as the callback URL in the App’s settings on GitHub before you save.",
    githubOpenAgain: "Open GitHub again",
    githubOpenAgainHint: "Create the App there and keep this page open. It is added here when GitHub sends you back.",
    githubStartAgain: "Start again",
    errorSetupRequired: 'This needs to be set up before it can be used.',
    removeTitle: ({ name }: { name: string }) => `Remove ${name}?`,
    removeBody: ({ name }: { name: string }) => `${name} stops being offered for sign-in. Accounts that used it are kept.`,
    removeBlocked: ({ accounts, connections }: { accounts: number; connections: number }) => `Still used by ${connections === 1 ? '1 Team connection' : `${connections} Team connections`} and ${accounts === 1 ? '1 account' : `${accounts} accounts`}. Remove those first.`,
    disableTitle: ({ name }: { name: string }) => `Turn off ${name}?`,
    disableBody: ({ name }: { name: string }) => `People can\u2019t sign in with ${name} until it\u2019s turned back on. Nothing is deleted.`,
    githubRemoveInstallationTitle: ({ name }: { name: string }) => `Remove the installation on ${name}?`,
    githubRemoveInstallationBody: ({ name }: { name: string }) => `This Home stops using the App on ${name}. Nothing changes on GitHub; uninstall it there if you no longer need it.`,
    removalPending: 'Sign-in is disabled, but removal has not finished. An administrator can try removing the connection again.',
    removeBlockedTitle: ({ name }: { name: string }) => `${name} can\u2019t be removed yet`,
    removeImpactPeople: ({ count }: { count: number }) => count === 1 ? '1 person signs in to this Team with it.' : `${count} people sign in to this Team with it.`,
    removeImpactNobody: 'No one signs in to this Team with it yet.',
    removeImpactKept: 'Their accounts and Team memberships are kept.',
    removeBlockedAlternateLogins: ({ count }: { count: number }) => count === 1 ? '1 person has no other way to sign in.' : `${count} people have no other way to sign in.`,
    removeBlockedDirectories: ({ count }: { count: number }) => count === 1 ? 'A directory source still uses it.' : `${count} directory sources still use it.`,
    removeBlockedGroups: ({ count }: { count: number }) => count === 1 ? 'A Group mapping still uses it.' : `${count} Group mappings still use it.`,
};


export const githubAccessWordsEnglish: Pick<Readonly<Record<IdentityAdministrationLanguage, GitHubAccessWords>>, "en"> = { en: {
        githubCurrentAccess: 'Current access',
        githubCurrentAccessSubtitle: 'Required by the enabled connections and directory sources that use this installation.',
        githubCurrentAccessEmpty: 'No access is required by enabled consumers.',
        githubSetupAccess: 'Setup and repair access',
        githubSetupAccessSubtitle: 'Access for configured connections, including disabled connections and paused directory sources. Grant missing access on GitHub before enabling or resuming them, then verify the installation again.',
        githubRemoveInstallationFor: ({ name }: { name: string }) => `Remove installation for ${name}`,
    } };


export const oidcEditorWordsEnglish: Pick<Readonly<Record<IdentityAdministrationLanguage, OidcEditorWords>>, "en"> = { en: {
        oidcPreviousCredentialWithdrawalUnconfirmed: 'Provider saved. The previous credential may still work. Revoke it at your identity provider.',
        oidcSecretAgainForRules: 'Enter the client secret again to save these rules.',
        oidcSecretAgainForSettings: 'Enter the client secret again if you change sign-in settings. Otherwise leave it blank.',
        oidcCallbackAfterIssuer: 'Enter the issuer URL to see this address.',
        oidcValidateNext: 'Under “Edit connection”, copy the callback URL, register it with your identity provider and choose “Validate configuration”. Then enable and test this connection here.',
        oidcSecretServiceMissing: 'This app can’t add this connection',
        oidcSecretServiceMissingHint: 'A separate service keeps client secrets for this Home, and this app can’t reach it. Open the Home in the latest Happier app and add the connection there.',
        clientAuthenticationMethod: 'Client authentication', clientSecretPost: 'POST body', clientSecretBasic: 'HTTP Basic', storeRefreshToken: 'Store refresh token', buttonColor: 'Sign-in button color', iconHint: 'Sign-in icon',
        allowRulesHint: 'Enter one value per line. Leave blank for no restriction.', brandingHint: 'Leave blank to use the default sign-in appearance.', invalidScopes: 'Include openid in the requested scopes.', refreshFailed: 'Couldn’t refresh this connection', refreshFailedHint: 'Your edits are kept. Retry to check for changes on the Home.',
        oidcValidationUnavailable: "This sign-in provider is unavailable for validation.",
        oidcConfigurationUnreadable: "The Home couldn’t read this provider’s saved settings.",
        oidcEndpointForbidden: "This Home doesn’t allow one of the provider’s sign-in addresses.",
        oidcIssuerMismatch: "The issuer reported by the provider doesn’t match the saved issuer URL.",
        oidcClientAuthenticationFailed: "The provider didn’t accept this connection’s client ID or client secret.",
        oidcDiscoveryFailed: "The Home couldn’t read the provider’s OpenID Connect configuration.",
    } };


export const identityAdministrationTranslationsEnglish = { en: build(en, githubAccessWordsEnglish.en, oidcEditorWordsEnglish.en) };
