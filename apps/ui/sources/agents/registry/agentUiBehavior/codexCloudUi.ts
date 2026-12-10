import { readCodexCloudNavigation } from '@happier-dev/plugins-codex/protocol/runtimeDescriptorV1';
import { CodexCloudControllerReadiness, CodexCloudEnvironmentField } from '@/components/sessions/new/placement/CodexCloudWhereFields';
import { t } from '@/text';

import type { AgentCloudHeaderPresentation, AgentCloudUi } from '../agentCloudUi';

export const codexCloudUi: AgentCloudUi = {
    label: () => t('newSession.codexCloud.inCloud'),
    title: () => t('newSession.codexCloud.provider'),
    environmentRequired: () => t('newSession.codexCloud.provideEnvironmentId'),
    textOnlyReason: () => t('newSession.codexCloud.textOnly'),
    consequence: machine => machine
        ? t('newSession.codexCloud.controllerConsequence', { machine })
        : t('newSession.codexCloud.consequence'),
    Environment: CodexCloudEnvironmentField,
    requiresLocalAgent: true,
    supportsDefaultEnvironment: true,
    Readiness: CodexCloudControllerReadiness,
    readHeader: (descriptor, providerSessionId) => {
        const navigation = readCodexCloudNavigation(descriptor, providerSessionId);
        if (!navigation) return null;
        const copy: AgentCloudHeaderPresentation['copy'][number][] = [];
        if (navigation.threadId) copy.push({ id: 'id', label: t('newSession.codexCloud.copyThreadId'), value: navigation.threadId });
        if (navigation.resumeCommand) copy.push({ id: 'resume', label: t('newSession.codexCloud.copyResumeCommand'), value: navigation.resumeCommand });
        return {
            navigation: { label: t('newSession.codexCloud.open'), url: navigation.url },
            copy,
            waiting: t('newSession.codexCloud.inputRequired'),
            paused: accepted => t(accepted ? 'newSession.codexCloud.activePaused' : 'newSession.codexCloud.statusPaused'),
        };
    },
};
