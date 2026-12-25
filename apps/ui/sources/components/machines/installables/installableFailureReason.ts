import { rateLimitBody } from '@/agents/machineAgents/installJobs/presentAgentInstallJobFailure';
import { t } from '@/text';

/** Why a tool or driver couldn't be downloaded, in the words Agent installs use; null for a cause that has no words here. */
export function installableFailureReason(failure: Readonly<{ code?: string; message: string }>): string | null {
    switch (failure.code) {
        case 'rate-limited': return rateLimitBody(failure.message);
        case 'download-failed': return t('agentInstallJob.downloadBody');
        default: return null;
    }
}
