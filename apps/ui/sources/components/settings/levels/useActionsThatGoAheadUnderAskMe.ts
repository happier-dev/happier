import * as React from 'react';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ASK_ME_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';
import { resolveActionTitle } from '@/text/actionTitles';

/** The Actions a person's own saved answers let an Agent do without asking, also under Ask me. */
export function readActionsThatGoAheadUnderAskMe(settings: ActionsSettingsV1 | null | undefined): string | null {
    const waived = Object.entries(settings?.approvalWaivedSurfaces ?? {}).filter(([, surfaces]) => surfaces.includes('agent'));
    const titles = waived.flatMap(([actionId]) => {
        const id = ActionIdSchema.safeParse(actionId);
        if (!id.success) return [];
        const spec = getActionSpec(id.data);
        // The approval owner answers both times; only the saved answers differ.
        const asks = (answers: ActionsSettingsV1 | null | undefined) => resolveActionApprovalRouting({ actionId: id.data, spec, settings: answers,
            context: { surface: 'agent', approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID } }).required;
        return !asks(settings) && asks({ v: 1, actions: {} }) ? [resolveActionTitle(actionId, spec)] : [];
    });
    return titles.length > 0 ? titles.join(', ') : null;
}

export function useActionsThatGoAheadUnderAskMe(scope: ServerAccountScope | null): string | null {
    const settings = useScopedAccountSettingsValues(scope, ['actionsSettingsV1']).settings?.actionsSettingsV1;
    return React.useMemo(() => readActionsThatGoAheadUnderAskMe(settings), [settings]);
}
