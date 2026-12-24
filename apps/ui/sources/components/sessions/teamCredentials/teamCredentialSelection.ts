import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';

import { Modal } from '@/modal';
import { t } from '@/text';
import {
    describeDirectDeliveryVisibility, UNKNOWN_DIRECT_DELIVERY_TARGET,
    type DirectDeliveryDisclosure, type DirectDeliveryDisclosureTranslationKey,
} from './directDeliveryDisclosure';

export type TeamCredentialSelectionConsequence = Readonly<{
    visibilityRequirement: 'team_visibility_required' | 'team_context_required' | 'none';
    /** Who can read the sign-in on the computer it goes to; null when it stays with the Team's broker. */
    directDelivery: DirectDeliveryDisclosure | null;
}>;
export type TeamCredentialSelectionConsequenceTranslationKey =
    | 'teams.credentials.usePolicy.visibilityNote'
    | DirectDeliveryDisclosureTranslationKey;

/** What choosing a Team's shared account means. Pickers say it beside the choice; the choice then carries it out. */
export function projectTeamCredentialSelectionConsequence(
    resource: Pick<TeamCredentialResourceCatalogEntryV1, 'sessionUsePolicy'>,
    deliveryMode: TeamCredentialRouteV1,
    directDelivery: DirectDeliveryDisclosure = UNKNOWN_DIRECT_DELIVERY_TARGET,
): TeamCredentialSelectionConsequence {
    return {
        visibilityRequirement: resource.sessionUsePolicy === 'team_visibility_required'
            || resource.sessionUsePolicy === 'team_context_required' ? resource.sessionUsePolicy : 'none',
        directDelivery: deliveryMode === 'direct' ? directDelivery : null,
    };
}

/** The one text for that consequence, or null when choosing the account changes nothing a person should know. */
export function describeTeamCredentialSelectionConsequence(
    consequence: TeamCredentialSelectionConsequence,
    translate: (key: TeamCredentialSelectionConsequenceTranslationKey) => string = t,
): string | null {
    return [
        consequence.visibilityRequirement === 'team_visibility_required'
            ? translate('teams.credentials.usePolicy.visibilityNote') : null,
        consequence.directDelivery
            ? describeDirectDeliveryVisibility(consequence.directDelivery, translate) : null,
    ].filter(Boolean).join(' ') || null;
}

/**
 * Takes a choice made in a picker. A shared account that changed while the person was choosing is not taken:
 * the text they read may no longer hold, so they are told and choose again.
 */
export function admitTeamCredentialSelection<TSelection>(params: Readonly<{
    resource: TeamCredentialResourceCatalogEntryV1 | null | undefined;
    deliveryMode: TeamCredentialRouteV1;
    selection: TSelection;
    isCurrent: () => boolean;
}>): Readonly<{
    resource: TeamCredentialResourceCatalogEntryV1;
    selection: TSelection;
    consequence: TeamCredentialSelectionConsequence;
}> | null {
    if (!params.resource || !params.isCurrent()) {
        Modal.alert(t('common.error'), t('teams.credentials.edit.conflict'));
        return null;
    }
    return {
        resource: params.resource,
        selection: params.selection,
        consequence: projectTeamCredentialSelectionConsequence(params.resource, params.deliveryMode),
    };
}
