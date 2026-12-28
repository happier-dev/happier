import * as React from 'react';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { describeProjectCommandSource } from '@/components/projects/projectSetup/projectScriptPresentation';
import { replaceActionTitle, useContributedActionTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { resolveActionTitle } from '@/text/actionTitles';

/**
 * The operation's title in the person's language: its computer stores the Action's English name.
 * A Project script is called what the Project calls it, or what it runs.
 */
export function useActionOperationTitle(snapshot: Pick<ActionOperationProjection['snapshot'], 'actionId' | 'title' | 'domainRef'> | null | undefined): string | null {
    const identity = React.useMemo(() => parseQualifiedPluginActionId(snapshot?.actionId), [snapshot?.actionId]);
    const contributed = useContributedActionTitle(identity, snapshot?.title);
    if (!snapshot) return null;
    const script = snapshot.domainRef?.kind === 'projectCommand' ? snapshot.domainRef.script : undefined;
    if (script) return script.name ?? describeProjectCommandSource(script.source).target;
    if (identity) return contributed ?? snapshot.title;
    const spec = findActionSpec(snapshot.actionId);
    return spec ? replaceActionTitle(snapshot.title, spec.title, resolveActionTitle(spec.id, spec)) : snapshot.title;
}
