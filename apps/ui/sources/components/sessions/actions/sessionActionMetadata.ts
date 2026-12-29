import { t, type TranslationKeyNoParams } from '@/text';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import type { SessionFollowHeaderPreset } from '@/components/sessions/follow/sessionFollowHeaderPreset';
import { readSessionFollowHeaderPreset, sessionFollowPresetLabel } from '@/components/sessions/follow/sessionFollowHeaderPreset';
import { REVIEW_QA_ENTRY_ID, SESSION_ACTION_FOLLOW_ID } from './sessionActionIds';
import type { SessionActionTarget } from './sessionActionTypes';

import { SESSION_ACTION_METADATA } from '@happier-dev/protocol/sessions/actions/sessionActionMetadata';
import { SESSION_BULK_ACTION_IDS } from './sessionBulkActionTypes';
import type { IconName } from '@/components/ui/icons/Icon';
import { SESSION_HEADER_MENU_SPEC_PRESENTATION, type SessionHeaderMenuGroup } from './sessionHeaderMenuGroups';

export type SessionActionIconName = IconName;

export type SessionActionMetadata = Readonly<{
    titleKey: TranslationKeyNoParams | 'bots.talk';
    subtitleKey?: TranslationKeyNoParams;
    icon: SessionActionIconName;
    /** Where the operation sits in the session's ⋯ menu. */
    group: SessionHeaderMenuGroup;
    menuOnly?: true;
    /**
     * The operation cannot be undone (Delete). It alone takes the danger tone and asks first; an
     * operation a person can reverse in one press (Archive, Stop, Stop managing) never does
     * (DESIGN.md: destructive treatment only for irreversible consequences).
     */
    irreversible?: true;
}>;

const reviewPresentation = SESSION_HEADER_MENU_SPEC_PRESENTATION[REVIEW_START_ACTION_ID_V1]!;
const METADATA_BY_ACTION_ID: Readonly<Record<string, SessionActionMetadata>> = {
    ...SESSION_ACTION_METADATA,
    [REVIEW_START_ACTION_ID_V1]: {
        ...reviewPresentation,
        titleKey: 'commandPalette.commands.startReviewRunTitle',
    },
    [REVIEW_QA_ENTRY_ID]: {
        ...reviewPresentation,
        titleKey: 'reviewWalkthrough.start.tryIt.runQa',
    },
    [SESSION_BULK_ACTION_IDS.tagsAdd]: {
        titleKey: 'sessionsList.selectionAddTags',
        icon: 'plus-circle', group: 'session',
    },
    [SESSION_BULK_ACTION_IDS.tagsRemove]: {
        titleKey: 'sessionsList.selectionRemoveTags',
        icon: 'minus-circle', group: 'session',
    },
    [SESSION_BULK_ACTION_IDS.tagsSet]: {
        titleKey: 'sessionsList.selectionSetTags',
        icon: 'tag', group: 'session',
    },
};

export function getSessionActionMetadata(actionId: string): SessionActionMetadata | null {
    return METADATA_BY_ACTION_ID[actionId] ?? null;
}

export function resolveSessionActionTitle(metadata: SessionActionMetadata, target?: SessionActionTarget,
    followPreset?: SessionFollowHeaderPreset | null): string {
    if (metadata === METADATA_BY_ACTION_ID[SESSION_ACTION_FOLLOW_ID] && target) {
        // Whoever already follows it changes how; nobody is asked to follow a second time.
        const preset = followPreset === undefined ? readSessionFollowHeaderPreset(target.session) : followPreset;
        if (preset && preset !== 'none') return `${t('session.follow.following')} · ${sessionFollowPresetLabel(preset)}`;
    }
    return metadata.titleKey === 'bots.talk'
        ? t('bots.talk', { name: target ? getSessionName(target.session, target.serverId) : t('session.folderless.untitledChat') })
        : t(metadata.titleKey);
}
