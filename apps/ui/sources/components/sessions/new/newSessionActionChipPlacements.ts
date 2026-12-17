import { t } from '@/text';
import type { AgentInputControlPlacement } from '@/components/sessions/agentInput/controls/agentInputControlTypes';

export const NEW_SESSION_TRIGGERS_CHIP_KEY = 'new-session-triggers';

export function getNewSessionCheckoutActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'checkout', title: t('newSession.sessionType.worktree'), icon: 'git-branch' };
}

function listingPlacement(
    id: string, title: string, icon: AgentInputControlPlacement['icon'], chosen: boolean,
): AgentInputControlPlacement {
    return { id, title, icon, line: 'secondary', menu: { group: 'listing' }, defaultPlacement: 'auto', hasContent: chosen };
}

export function getNewSessionOrganizationActionChipPlacement(id: 'organization' | 'tags', options?: Readonly<{ chosen?: boolean }>): AgentInputControlPlacement {
    return id === 'organization'
        ? { ...listingPlacement(id, t('sessionsList.sectionTitle'), 'list', options?.chosen === true),
            menu: { group: 'listing', showWhenPinned: true } }
        : listingPlacement(id, t('sessionTags.title'), 'tag', options?.chosen === true);
}

/** The space a new session starts in, beside its section and tags. */
export const NEW_SESSION_SPACE_CHIP_KEY = 'new-session-space';
export function getNewSessionSpaceActionChipPlacement(options?: Readonly<{ chosen?: boolean }>): AgentInputControlPlacement {
    return listingPlacement(`organization:${NEW_SESSION_SPACE_CHIP_KEY}`, t('sessionsList.spacesPickerTitle'), 'squares-four', options?.chosen === true);
}

export function getNewSessionTriggersActionChipPlacement(options?: Readonly<{ chosen?: boolean }>): AgentInputControlPlacement {
    return { id: `automation:${NEW_SESSION_TRIGGERS_CHIP_KEY}`, title: t('workflows.triggers.section.title'), icon: 'lightning',
        menu: { group: 'start', showWhenPinned: true }, defaultPlacement: 'auto', hasContent: options?.chosen === true };
}
