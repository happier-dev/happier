import * as React from 'react';
import { AppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { qualifyPaneScopeId } from '@/components/appShell/panes/paneScopeIdentity';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';

/** Each Discussion keeps its own side pane; one not yet created keeps it under its draft. */
export function buildDiscussionPaneScopeId(target: Readonly<{ discussionId?: string | null; draftId?: string | null }>): string {
    return target.discussionId ? `discussion:${target.discussionId}` : `discussion:new:${target.draftId ?? ''}`;
}

/** What a person opened beside a draft stays open beside the Discussion its first message creates. */
export function useCarryDraftPane(draftId: string | undefined): (discussionId: string) => void {
    const instanceKey = useDestinationInstanceKey();
    const panes = React.useContext(AppPaneContext);
    return React.useCallback((discussionId: string) => {
        const context = panes?.getSnapshot();
        const scope = context?.getReadState().scopes[qualifyPaneScopeId(buildDiscussionPaneScopeId({ draftId }), instanceKey)];
        if (!context || !scope) return;
        context.dispatch({ type: 'restoreScope', scope,
            scopeId: qualifyPaneScopeId(buildDiscussionPaneScopeId({ discussionId }), instanceKey) });
    }, [draftId, instanceKey, panes]);
}
