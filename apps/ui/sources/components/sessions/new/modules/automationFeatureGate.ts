import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';

export function resolveAutomationAuthoringAvailability(params: { automationsEnabled: boolean; cloudSelected?: boolean }) {
    if (!params.automationsEnabled) return 'feature_unavailable';
    return params.cloudSelected ? 'cloud_unavailable' : 'available';
}

export function resolveEffectiveAutomationDraft(params: {
    draft: NewSessionAutomationDraft;
    automationsEnabled: boolean;
    cloudSelected?: boolean;
}): NewSessionAutomationDraft {
    if (resolveAutomationAuthoringAvailability(params) === 'available') {
        return params.draft;
    }
    if (!params.draft.enabled) {
        return params.draft;
    }
    return {
        ...params.draft,
        enabled: false,
    };
}

export function shouldShowAutomationActionChips(params: { automationsEnabled: boolean; cloudSelected?: boolean }): boolean {
    return resolveAutomationAuthoringAvailability(params) === 'available';
}
