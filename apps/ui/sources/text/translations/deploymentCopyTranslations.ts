import type { SupportedLanguage } from '../_all';

export type DeploymentCopyTranslations = Readonly<{
  menu: string;
  name: (params: { name: string }) => string;
  preparePrompt: (params: { name: string; sourceId: string; environmentId: string }) => string;
  title: string;
  description: string;
  /** A copy with no references to choose: the header promises no choice. */
  descriptionNoChoice: string;
  /** The Review's items, each named for what it is. */
  reviewOwnServer: string;
  reviewServiceExport: (params: { name: string }) => string;
  reviewRetained: (params: { count: number }) => string;
  reviewDataRestore: (params: { name: string }) => string;
  reviewDataEmpty: (params: { name: string }) => string;
  reviewDataReuse: (params: { name: string }) => string;
  reviewDataOmit: (params: { name: string }) => string;
  restoreSkipped: (params: { names: string }) => string;
  restoreSourceChanged: string;
  /** The copy exists; each step below says what happens to its data. */
  restoreStarted: string;
  restorePending: string;
  /** What the notice’s two buttons do to the data that still waits. */
  restorePendingBody: (params: { names: string }) => string;
  restoreStarting: (params: { names: string }) => string;
  restoreFrom: (params: { name: string; time: string }) => string;
  restoreDone: string;
  /** A folder backup can’t fill a copy, so the copy says that this service starts empty. */
  dataStartsEmpty: (params: { name: string }) => string;
  openSourceEnvironment: string;
  hostBindNotIsolated: (params: { service: string }) => string;
  variableHostFolder: (params: { service: string; setting: string }) => string;
  repositoryStorageUnchecked: string;
  volumeNotIsolated: (params: { volume: string }) => string;
  bindings: string;
  same: string;
  choose: string;
  omit: string;
  include: string;
  domainsStay: string;
  dataTitle: string;
  dataOmit: string;
  dataOmitHint: string;
  dataRestoreUnavailable: string;
  dataConnections: string;
  dataConnectionsHint: string;
  dataConnectionsUnavailable: string;
  dataReuse: string;
  dataReuseHint: string;
  dataEmpty: string;
  dataEmptyHint: string;
  dataEmptyUnavailable: string;
  dataRestore: string;
  dataRestoreHint: string;
  prepareTitle: string;
  prepareBody: string;
  refresh: string;
  permission: string;
  machine: string;
  repository: string;
  unsupported: string;
  retry: string;
}>;

export const deploymentCopyTranslations = {
  "en": {
    name: ({ name }) => `${name} copy`,
    preparePrompt: ({ name, sourceId, environmentId }) => `Prepare deployment for Environment ${name} (${environmentId}), Project Source ${sourceId}. Inspect its repository and instructions. Propose a Dockerfile, compose.yaml and health check in a pull request for me to review. Do not merge or deploy.`,
    menu: "Duplicate environment…",
    title: "Duplicate environment",
    description: "Makes a second environment with the same setup. Choose what to take along; nothing runs until you deploy.",
    descriptionNoChoice: "Makes a second environment with the same setup. Nothing runs until you deploy.",
    reviewOwnServer: "Rollout and restore settings",
    reviewServiceExport: ({ name }) => `Private share: ${name}, on the Happier network`,
    reviewDataRestore: ({ name }) => `Restore ${name} from backup after Create.`,
    reviewDataEmpty: ({ name }) => `${name} starts empty.`,
    reviewDataReuse: ({ name }) => `Reuse the connection to ${name}.`,
    reviewDataOmit: ({ name }) => `Leave ${name} unattached.`,
    restoreSkipped: ({ names }) => `Restore skipped for ${names}.`,
    restoreSourceChanged: "The source environment changed. Open it to start a new Duplicate review.",
    restoreStarted: "The copy is created. Keep this page open while its data is restored; the app starts when you deploy it.",
    restorePending: "Database restore pending",
    restorePendingBody: ({ names }) => `Continue restores ${names} from the chosen backup. Skip keeps the data as it is now.`,
    restoreStarting: ({ names }) => `Starting ${names}`,
    restoreFrom: ({ name, time }) => `${name} · backup from ${time}`,
    restoreDone: "Data restored. Nothing else runs yet: open the environment and deploy it.",
    dataStartsEmpty: ({ name }) => `${name} starts empty.`,
    openSourceEnvironment: "Open source environment",
    volumeNotIsolated: ({ volume }) => `Compose volume ${volume} would be shared with the source. Create a new Environment with a Compose file that uses its own volume.`,
    hostBindNotIsolated: ({ service }) => `Service ${service} uses a host folder. Create a new Environment with a Compose file that uses its own volume.`,
    variableHostFolder: ({ service, setting }) => `Service ${service} uses ${setting} for a folder. The copy may share that folder with the original.`,
    repositoryStorageUnchecked: 'Folders and volumes from the repository’s setup file aren’t checked.',
    reviewRetained: ({ count }) => `Keeps ${count} previous ${count === 1 ? 'version' : 'versions'} for rollback`,
    bindings: "What comes along",
    same: "Use the same",
    choose: "Choose another…",
    omit: "Leave empty",
    include: "Include",
    domainsStay: "Domains stay with the source: an address belongs to one environment.",
    dataTitle: "Data",
    dataOmit: "Don’t attach",
    dataOmitHint: "Creates this environment without this data attachment.",
    dataRestoreUnavailable: "Restoring a backup while duplicating is not available for this data.",
    dataConnections: "Shared connections",
    dataConnectionsHint: "Choose the saved connections this copy will use. The database stays attached to the source environment.",
    dataConnectionsUnavailable: "No saved connection variables are selected. Select one above, or choose another data option.",
    dataReuse: "Reuse",
    dataReuseHint: "Both environments use the same data.",
    dataEmpty: "Start empty",
    dataEmptyHint: "Attaches new, empty data. Configure its connections after creating the environment.",
    dataEmptyUnavailable: "This provider does not support creating an empty database.",
    dataRestore: "Restore latest backup",
    dataRestoreHint: "A new copy from the source’s latest backup.",
    prepareTitle: "No compose.yaml · ask an agent",
    prepareBody: "Open Start to ask an agent for a Dockerfile, compose.yaml and a health check in a pull request you review.",
    refresh: "These details are out of date. Refresh the Environment, review its latest settings, then try again.",
    permission: "Your access does not allow this operation. Ask an Environment manager for access, then try again.",
    machine: "The controller Machine is unavailable. Bring the controller Machine online, then try again.",
    repository: "No repository checkout is selected. Choose a repository checkout in Start and prepare it before deploying.",
    unsupported: "This target cannot perform this operation. Choose a supported target or change the selection.",
    retry: "The operation was refused. Check the reason, adjust the selection and try again.",
  },
} satisfies Pick<Record<SupportedLanguage, DeploymentCopyTranslations>, 'en'>;
