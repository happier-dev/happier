import type { SupportedLanguage } from '../_all';

type MountCopy = (params: { service: string; mount: string }) => string;
export type DeploymentMoveTranslation = Readonly<Record<'menu' | 'title' | 'description' | 'restriction' | 'localData' | 'stateless' | 'service' | 'source' | 'destination' | 'run' | 'dataReviewLead' | 'writers' | 'writerReviewRequired' | 'noRunningWriter' | 'noConnectedServices' | 'stopped', string> & {
    writableHostMount: MountCopy;
    anonymousVolume: MountCopy;
    unresolvedMount: MountCopy;
}>;

export const deploymentMoveTranslations = {
  "en": {
    "service": "Service to check",
    "dataReviewLead": "Review the source services to stop and the app changes. The Workflow stops writes, verifies a final backup, restores and checks the destination, then deploys the app. The original data stays on the source. An uncertain cutover needs your decision in the run before continuing.",
    "writers": "Services to stop",
    "writerReviewRequired": "The source writers could not be identified. Review the source services and their running state, then try again.",
    "noRunningWriter": "Start the app services that should use the moved database, then review Move again.",
    "noConnectedServices": "No service in this Environment connects to this database.",
    "stopped": "Already stopped · stays stopped",
    "menu": "Move to another Machine…",
    "title": "Move to another Machine",
    "description": "Uses the deployed version. The source stays online until the destination is healthy.",
    writableHostMount: ({ service, mount }: { service: string; mount: string }) => `${service} mounts ${mount} from the Machine. If it holds no data, mark it read-only (:ro), deploy, then try again.`,
    anonymousVolume: ({ service, mount }: { service: string; mount: string }) => `${service} uses an anonymous volume at ${mount}. Move is only for apps without local data.`,
    unresolvedMount: ({ service, mount }: { service: string; mount: string }) => `Happier couldn’t tell what ${service} mounts at ${mount}. Check the Compose definition before moving.`,
    "restriction": "Move a repository or stored Compose app without Domains or local data. Deploy any saved Compose changes before moving.",
    "localData": "This app keeps data on its current Machine. Review database options.",
    "stateless": "This app has no local data to move",
    "source": "From",
    "destination": "To",
    "run": "Move"
  },
} satisfies Pick<Record<SupportedLanguage, DeploymentMoveTranslation>, 'en'>;
