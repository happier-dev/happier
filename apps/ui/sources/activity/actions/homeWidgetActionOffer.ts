import type { ActionId } from '@happier-dev/protocol/actions/actionIds';

import { activityItemInstanceKey } from '@/activity/source/activityItemInstanceKey';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export const HOME_WIDGET_INTERACTION_SOURCE_PREFIX = 'HappierWidget.';

export type HomeWidgetActionKind = 'allowOnce' | 'deny' | 'approve' | 'retry' | 'markSeen' | 'laterToday';

export type HomeWidgetActionOffer = Readonly<{
    kind: HomeWidgetActionKind;
    target: string;
    actionId: ActionId;
    payload: unknown;
    scope: ServerAccountScope;
    sessionId?: string;
}>;

/** The App Group and the two-string intent only carry the opaque offer address. */
export function createHomeWidgetActionOffer(subjectId: string,
    offer: Omit<HomeWidgetActionOffer, 'target'>,
): HomeWidgetActionOffer {
    return {
        ...offer,
        target: activityItemInstanceKey(offer.scope, JSON.stringify([subjectId, offer.kind, offer.actionId, offer.payload])),
    };
}
