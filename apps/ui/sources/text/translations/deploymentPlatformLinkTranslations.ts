import type { SupportedLanguage } from '../_all';

/**
 * Add a platform target: link an Environment to a project the person already has on a hosting platform
 * (from the plugins' own deployment targets), from the Environment page and the new-environment draft.
 */
export type DeploymentPlatformLinkCopy = Readonly<{
  detachLead: (params: { name: string; platform: string }) => string;
  detachBody: (params: { platform: string }) => string;
  removalTitle: (params: { resource: string }) => string;
  removalLead: (params: { resource: string; platform: string }) => string;
  keepTitle: (params: { platform: string }) => string;
  keepBody: (params: { resource: string; platform: string }) => string;
  keepBodyData: (params: { resource: string; platform: string }) => string;
  deleteTitle: (params: { platform: string }) => string;
  deleteBody: (params: { resource: string; platform: string }) => string;
  environmentRemoved: (params: { name: string }) => string;
  resourceAbsent: (params: { resource: string; platform: string }) => string;
  resourceUnlinked: (params: { resource: string; platform: string }) => string;
  deleteConsequence: (params: { resource: string; platform: string }) => string;
  typeToDelete: (params: { resource: string }) => string;
  confirmDelete: (params: { resource: string }) => string;
  confirmDeleteWithEnvironment: (params: { name: string; resource: string }) => string;
  createOnMachine: string;
  finishLinkingOnMachine: string;
  openProvider: string;
  recoveryUnavailable: string;
  modeTitle: string;
  modeExisting: string;
  modeCreate: string;
  createNew: string;
  newResource: (params: { resource: string }) => string;
  chooseExisting: (params: { resource: string }) => string;
  create: (params: { platform: string }) => string;
  createConsequences: string;
  gitCreateProductionPush: (params: { resourceName: string; repository: string; productionBranch: string }) => string;
  gitCreateFollowsBranch: (params: { resourceName: string; repository: string; productionBranch: string; platform: string }) => string;
  createParentReview: (params: { name: string; scope: string }) => string;
  reviewMissing: (params: { field: string }) => string;
  provisioned: string;
  created: string;
  branchSet: (params: { branch: string }) => string;
  branchDefaultKept: (params: { branch: string; requestedBranch: string }) => string;
  branchUnconfirmed: (params: { requestedBranch: string }) => string;
  finishLinking: string;
  useNamedResource: (params: { name: string }) => string;
  outcomeUnknown: string;
  outcomeUnknownBody: string;
  /** Setup's stop when the chosen resource already belongs to an Environment (R6 D9), named by that Environment. */
  duplicate: (params: { environment: string }) => string;
  duplicateBody: string;
  useExisting: (params: { environment: string }) => string;
  anotherEnvironment: string;
  accessTitle: string;
  deploysUse: (params: { platform: string }) => string;
  personalAccessDependency: string;
  connectionPersonalNote: string;
  connectionTeamNote: string;
  teamAccessDependency: string;
  providerAccount: string;
  providerProject: string;
  providerScope: string;
  title: (params: { name: string }) => string;
  lead: string;
  leadCreate: (params: { platform: string }) => string;
  add: string;
  usePlatform: string;
  platform: string;
  sourceMethod: string;
  gitIntegration: string;
  upload: string;
  gitIntegrationBody: string;
  uploadBody: string;
  sourceManifest: string;
  buildImage: string;
  buildToolchain: string;
  buildOutputManifest: string;
  loading: string;
  failed: string;
  empty: string;
  emptyBody: string;
  check: string;
  checkAgain: string;
  link: (params: { platform: string }) => string;
  ready: string;
  /** The platform's own Git app is the grant that is missing, so the platform is named, never "this project". */
  needsGit: (params: { platform: string }) => string;
  needsGitBody: string;
  repositoryAccessUnobservable: (params: { platform: string }) => string;
  repositoryAccessUnobservableBody: (params: { platform: string }) => string;
  repositoryRequired: string;
  repositoryRequiredBody: string;
  grant: string;
  refused: string;
  linkRefused: string;
  onMachine: string;
  platformLater: string;
  deploysFrom: string;
  deploysFromBody: string;
  onPlatformTitle: (params: { platform: string }) => string;
  onPlatformBody: string;
  platformBuilds: string;
  managersOnly: string;
  refusedRemedy: string;
  connectionRequiresPermission: (params: { permission: string }) => string;
  nothingDeployedBody: string;
  deployNoPlatform: string;
  connectTitle: (params: { platform: string }) => string;
  connectBody: (params: { platform: string }) => string;
  connectAction: (params: { platform: string }) => string;
  choicesFailed: (params: { platform: string }) => string;
  choicesFailedBody: string;
  choicesMissingScope: string;
  connection: string;
  account: string;
  connectAnother: string;
  hostNeedsSetup: string;
  hostSetupBody: string;
  hostSetupAction: (params: { machine: string }) => string;
  hostReviewShort: string;
  hostUnchecked: string;
  hostUncheckedBody: (params: { machine: string }) => string;
  brokerPilot: Readonly<{
    title: string;
    package: string;
    packageBody: string;
    usePackage: string;
    check: string;
    enroll: string;
    rotate: string;
    withdraw: string;
    withdrawBody: string;
    invalidPackage: string;
    nativeOnly: string;
    savedSecretConsent: string;
    branchDiffers: (params: { branch: string; checkedBranch: string }) => string;
    grantPinUnavailable?: string;
    signerUnavailable: string;
    alreadyLinked: string;
    uncertain: string;
    readResult: string;
    enrolled: string;
    withdrawn: string;
    storageFailed: string;
    target: (params: { repository: string; project: string; account: string }) => string;
  }>;
  homeToken: string;
  homeTokenChoose: string;
  homeTokenTeam: string;
  teamKeyOnlyYou: string;
  teamKeyOnlyYouBody: string;
  teamKeyRelink: (params: { platform: string }) => string;
  teamKeyRelinkBody: (params: { platform: string }) => string;
  homeTokenNew: string;
  homeTokenNewTitle: (params: { platform: string }) => string;
  homeTokenPlaceholder: (params: { platform: string }) => string;
  homeTokenName: (params: { platform: string }) => string;
  homeTokenSave: string;
  homeTokenSaveFailed: string;
  homeTokensFailed: string;
  onPlatformBodyHome: string;
  /** Shown where a Team's Environment deploys without a Machine: who can read what of it, and what nobody reads there. */
  homeCanRead: string;
  /** A Team's deploys have no computer chosen yet. */
  chooseDeploysFrom: string;
  /** An Environment without a Machine on a Home whose Broker doesn't take this platform. */
  needsMachine: (params: { platform: string }) => string;
  /** Variables of an Environment without a Machine that this device, Account or Home can't send. */
  variablesNeedMachine: string;
  variablesNeedMachineBody: (params: { platform: string }) => string;
  variablesNeedPhoneOrMachine: string;
  variablesNeedPhoneOrMachineBody: (params: { platform: string }) => string;
  /** The Environment got a Machine after the platform was linked with a key the Home or its key service keeps. */
  variablesNeedRelink: (params: { platform: string }) => string;
  variablesNeedRelinkBody: (params: { platform: string }) => string;
  /** A hosted grant Link's withdrawal from any signed-in device (Permissions → Platform access). */
  /** The Broker did not acknowledge the close: the grant may still be open. The row's Retry is safe to press. */
  /** A removal whose Broker grant close the Home could not get acknowledged; the result offers Retry. */
}>;

export const deploymentPlatformLinkTranslations = {
  en: {
    brokerPilot: {
      title: "Private Vercel inspection",
      package: "Enrollment package",
      packageBody: "Paste the package your operator gave you through the trusted channel.",
      usePackage: "Use enrollment package",
      check: "Check Vercel project",
      enroll: "Enroll token",
      rotate: "Rotate token",
      withdraw: "Withdraw token",
      withdrawBody: "The private service will stop accepting new checks with this token.",
      invalidPackage: "This enrollment package does not match this project and account.",
      nativeOnly: "This works only in the Happier app on your phone or computer, not in a browser.",
      savedSecretConsent: "Saving adds this token to Saved Secrets. Only the private service can use it for deployments.",
      branchDiffers: ({ branch, checkedBranch }) => `Vercel deploys ${checkedBranch}, but this Environment uses ${branch}. Choose the same branch in both, then check again.`,
      grantPinUnavailable: "This app is missing the private service’s key for this Home.",
      signerUnavailable: "This device cannot sign for this enrollment. Check the account, project source, and package with your operator.",
      alreadyLinked: "This Vercel project is already linked.",
      uncertain: "We couldn’t confirm the result. You can ask for the same result without starting another check.",
      readResult: "Read the same result",
      enrolled: "Token saved in the private service",
      withdrawn: "Token withdrawn",
      storageFailed: "This device couldn’t save the latest enrollment package.",
      target: ({ repository, project, account }) => `${repository} · ${project} · ${account}`,
    },
    detachLead: ({ name, platform }) => `Happier stops managing ${name}; it keeps running on ${platform} and can still cost money there.`,
    detachBody: ({ platform }) => `The workload keeps running on ${platform}, with its data and ongoing costs. To stop or delete it, do so in ${platform}.`,
    removalTitle: ({ resource }) => `Unlink or delete ${resource}`,
    removalLead: ({ resource, platform }) => `${resource} runs on ${platform}. Keep it there, or delete it at ${platform}.`,
    keepTitle: ({ platform }) => `Keep it on ${platform}`,
    keepBody: ({ resource, platform }) => `${resource} keeps running on ${platform} with its data and costs. Happier stops deploying to it.`,
    keepBodyData: ({ resource, platform }) => `${resource} stays on ${platform} with its data and costs. Happier stops managing it.`,
    deleteTitle: ({ platform }) => `Delete at ${platform}`,
    deleteBody: ({ resource, platform }) => `${platform} deletes ${resource}. This can’t be undone.`,
    environmentRemoved: ({ name }) => `${name} removed from Happier`,
    resourceAbsent: ({ resource, platform }) => `${resource} is no longer on ${platform}.`,
    resourceUnlinked: ({ resource, platform }) => `Happier unlinked ${resource} on ${platform}.`,
    deleteConsequence: ({ resource, platform }) => `Delete ${resource} at ${platform}?`,
    typeToDelete: ({ resource }) => `Type ${resource} to delete it`,
    confirmDelete: ({ resource }) => `Delete ${resource}`,
    confirmDeleteWithEnvironment: ({ name, resource }) => `Delete ${name} and ${resource}`,
    createOnMachine: "Create on",
    finishLinkingOnMachine: "Finish linking on",
    openProvider: "Open in provider",
    recoveryUnavailable: "Creation result is unavailable",
    modeTitle: "Start from",
    modeExisting: "Existing",
    modeCreate: "New",
    createNew: "Create new",
    newResource: ({ resource }) => `New ${resource}…`,
    chooseExisting: ({ resource }) => `Choose an existing ${resource}`,
    create: ({ platform }) => `Create and link ${platform}`,
    createConsequences: `Creates a resource. Provider charges may apply.`,
    gitCreateProductionPush: ({ repository, productionBranch }) => `From ${repository} on ${productionBranch}. Each push to ${productionBranch} deploys again.`,
    gitCreateFollowsBranch: ({ repository, productionBranch, platform }) => `From ${repository} on ${productionBranch}. ${platform} redeploys when ${productionBranch} changes.`,
    createParentReview: ({ name, scope }) => `Creates ${name} in ${scope}.`,
    reviewMissing: ({ field }) => `${field} is still needed.`,
    provisioned: "The resource is ready on the platform; linking is incomplete",
    created: "Project created and linked",
    branchSet: ({ branch }) => `Production branch: ${branch}.`,
    branchDefaultKept: ({ branch, requestedBranch }) => `Production branch remains ${branch}. Could not set ${requestedBranch}; change it in the provider.`,
    branchUnconfirmed: ({ requestedBranch }) => `Update to ${requestedBranch} is unconfirmed. The provider may still use the repository’s default branch; check it in the provider.`,
    finishLinking: "Finish linking",
    useNamedResource: ({ name }) => `Use ${name}`,
    outcomeUnknown: "The provider has not confirmed whether creation finished",
    outcomeUnknownBody: "Check the provider before choosing another resource. Happier will not create it again.",
    duplicate: ({ environment }) => `${environment} already deploys here`,
    duplicateBody: "Use that Environment, or choose another one above.",
    useExisting: ({ environment }) => `Use ${environment}`,
    anotherEnvironment: "Another Environment",
    accessTitle: "Deployment access",
    deploysUse: ({ platform }) => `Deploys use this ${platform} connection`,
    personalAccessDependency: "This personal connection must remain available for deployments to work. Removing it or losing provider access stops future deployments.",
    connectionPersonalNote: "Yours · deploys stop if you remove it or lose access",
    connectionTeamNote: "Your Team’s · deploys stop if the Team removes it or loses access",
    teamAccessDependency: "Deployments depend on this Team credential remaining available and retaining provider access.",
    providerAccount: "Provider account or team",
    providerProject: "Provider project",
    providerScope: "Provider environment",
    sourceManifest: "Source manifest",
    buildImage: "Build container",
    buildToolchain: "Build toolchain",
    buildOutputManifest: "Build output manifest",
    sourceMethod: "Deploy method",
    gitIntegration: "Git integration",
    upload: "Upload",
    gitIntegrationBody: "The platform reads the reviewed commit from its connected repository.",
    uploadBody: "Happier sends the reviewed commit from your Machine, without provider Git access.",
    title: ({ name }) => `Deploy ${name} to a platform`,
    lead: 'Link a project you already have on a hosting platform. Linking changes nothing there; the next Deploy does.',
    leadCreate: ({ platform }) => `Create a new resource on ${platform} and link it here. It is created as soon as you confirm.`,
    add: 'Add platform',
    usePlatform: 'Use a platform',
    platform: 'Platform',
    loading: 'Finding platforms…',
    failed: 'Couldn’t load platforms',
    empty: 'No platform is turned on',
    emptyBody: 'Turn on a deployment plugin in Plugins to link a platform.',
    check: 'Check',
    checkAgain: 'Check again',
    link: ({ platform }) => `Link ${platform}`,
    ready: 'Ready to link',
    needsGit: ({ platform }) => `${platform} can’t see your repository yet`,
    needsGitBody: 'Give it access, then check again.',
    repositoryAccessUnobservable: ({ platform }) => `Can’t verify ${platform} repository access before Create`,
    repositoryAccessUnobservableBody: ({ platform }) => `${platform} shows Git access after the Pages project exists. You can give access now or continue with Create.`,
    repositoryRequired: 'This Source needs a repository',
    repositoryRequiredBody: 'Connect a repository to this Source, then check again.',
    grant: 'Give access',
    refused: 'Couldn’t check this project',
    linkRefused: 'Couldn’t link this project',
    onMachine: 'A machine you have',
    platformLater: 'You choose the platform project right after you create it.',
    deploysFrom: 'Deploys from',
    deploysFromBody: "Happier deploys to the platform from this Machine.",
    onPlatformTitle: ({ platform }) => `On ${platform}`,
    // The step's description already says that linking deploys nothing (one message per state, DESIGN-ACCEPT C2).
    onPlatformBody: 'Pick the account, then the project.',
    platformBuilds: 'The platform builds this project’s repository at the branch you choose.',
    managersOnly: 'Only managers of this environment can link a platform.',
    refusedRemedy: 'Check the account and project you chose, then check again.',
    connectionRequiresPermission: ({ permission }) => `Check that the connection has ${permission}, then reconnect.`,
    nothingDeployedBody: 'The first deploy builds this branch on the platform you link.',
    deployNoPlatform: 'This environment has no platform project to deploy to yet.',
    connectTitle: ({ platform }) => `Connect ${platform} to deploy here`,
    connectBody: ({ platform }) => `Happier links this environment to a ${platform} project, and checks what your token can do before it links and tells you what’s missing.`,
    connectAction: ({ platform }) => `Connect ${platform}`,
    choicesFailed: ({ platform }) => `Couldn’t read your ${platform} choices`,
    choicesFailedBody: "Check that the connection can see your projects, then retry.",
    choicesMissingScope: "This project is no longer available. Choose another project.",
    connection: "Connection",
    account: "Account",
    connectAnother: "Connect another account…",
    hostNeedsSetup: 'This Machine isn’t set up to host deploys yet',
    hostSetupBody: "You review every change before anything runs. Saving this environment can wait until then.",
    hostSetupAction: ({ machine }) => `Set up ${machine}`,
    hostReviewShort: 'Review setup',
    hostUnchecked: 'Couldn’t check whether this Machine can host deploys',
    hostUncheckedBody: ({ machine }) => `Review setup opens ${machine}’s setup, where Happier checks it can build and run apps.`,
    homeToken: 'Token',
    homeTokenChoose: 'Choose a token',
    homeTokenTeam: 'Everyone in the Team who can deploy can use it',
    teamKeyOnlyYou: 'Only you can deploy with this key so far',
    teamKeyOnlyYouBody: 'Let your Team use it so they can deploy too. They never see the key.',
    teamKeyRelink: ({ platform }) => `Link ${platform} again so your Team can deploy`,
    teamKeyRelinkBody: ({ platform }) => `You shared the key after linking. Unlink ${platform}, then link it again. Your app keeps running.`,
    homeTokenNew: 'New token…',
    homeTokenNewTitle: ({ platform }) => `New ${platform} token`,
    homeTokenPlaceholder: ({ platform }) => `Paste a ${platform} API token`,
    homeTokenName: ({ platform }) => `${platform} deploy token`,
    homeTokenSave: 'Save token',
    homeTokenSaveFailed: 'Couldn’t save this token',
    homeTokensFailed: 'Couldn’t read your saved tokens',
    onPlatformBodyHome: 'Pick the token, then a project that already exists.',
    homeCanRead: "This Home and everyone in the Team with access can read this environment’s repository, build settings, names of variables, log destinations and address, and who deployed when, even if their own account is encrypted. The values of variables and the key are never shown.",
    chooseDeploysFrom: "Choose where it deploys from",
    needsMachine: ({ platform }) => `On this Home, ${platform} deploys from one of your Machines. Choose the Machine in this environment’s settings.`,
    variablesNeedMachine: 'Changing these variables needs a machine',
    variablesNeedMachineBody: ({ platform }) => `Without one, Happier can’t send them to ${platform} from here. After you choose a machine, link ${platform} again; Happier can’t deploy until you do.`,
    variablesNeedPhoneOrMachine: 'Change these variables in the Happier app, or choose a machine',
    variablesNeedPhoneOrMachineBody: ({ platform }) => `This app can’t send them to ${platform}, but the Happier app on your phone or computer can. If you choose a machine instead, link ${platform} again afterwards; Happier can’t deploy until you do.`,
    variablesNeedRelink: ({ platform }) => `Link ${platform} again to change these variables`,
    variablesNeedRelinkBody: ({ platform }) => `This environment has a machine now, but ${platform} was linked without one. Unlink it, then link it again. Your app keeps running on ${platform}, and linking sends your saved variables.`,
  },
} satisfies Pick<Record<SupportedLanguage, DeploymentPlatformLinkCopy>, 'en'>;
