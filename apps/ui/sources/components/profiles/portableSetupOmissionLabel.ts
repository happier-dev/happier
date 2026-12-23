import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import { t } from '@/text';

export function portableSetupOmissionLabel(field: PortableStartOmissionV1): string {
    switch (field) {
        case 'placement': return t('profiles.launchPlacement.title');
        case 'agent': return t('agentInput.agent.sectionTitle');
        case 'model': return t('newSession.wizardSection.model');
        case 'environment': return t('profiles.environmentVariables.title');
        case 'accounts': return t('connectedServices.authChip.label');
        case 'approval': return t('workflows.editor.approvalProfile');
        case 'instructions': return t('botTemplates.instructions');
        case 'secrets': return t('settings.secrets');
        case 'tools': return t('capabilities.session.sheet.title');
        case 'automations': return t('workflows.triggers.section.title');
        case 'crew': return t('actionFamilies.crews');
        case 'role': return t('actionFamilies.roles');
        case 'preset': return t('actionFamilies.launch_profiles');
    }
}
