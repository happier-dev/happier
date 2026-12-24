import * as React from 'react';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { replaceActionTitle, useContributedActionTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { resolveActionTitle } from '@/text/actionTitles';

/** The operation's title in the person's language: its computer stores the Action's English name. */
export function useActionOperationTitle(snapshot: Pick<ActionOperationProjection['snapshot'], 'actionId' | 'title'> | null | undefined): string | null {
    const identity = React.useMemo(() => parseQualifiedPluginActionId(snapshot?.actionId), [snapshot?.actionId]);
    const contributed = useContributedActionTitle(identity, snapshot?.title);
    if (!snapshot) return null;
    if (identity) return contributed ?? snapshot.title;
    const spec = findActionSpec(snapshot.actionId);
    return spec ? replaceActionTitle(snapshot.title, spec.title, resolveActionTitle(spec.id, spec)) : snapshot.title;
}
