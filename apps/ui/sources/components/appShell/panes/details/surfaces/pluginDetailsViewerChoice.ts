import * as React from 'react';

import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';

export type PluginDetailsViewerChoice = Readonly<{
    /** `builtin`, `text`, or a canonical `openableContentViewer:*` projection id. */
    id: string;
    label: string;
    /** Plugin attribution or availability state shown below the label. */
    detail?: string;
    selected: boolean;
    /** Retained unavailable preferences stay visible but cannot be selected. */
    disabled?: boolean;
}>;

/** Host chrome consumes these choices from the file-opening owner. */
export type PluginDetailsViewerChoiceModel = Readonly<{
    candidates: readonly PluginDetailsViewerChoice[];
    selectCandidate: (candidateId: string) => Promise<void>;
}>;

export function usePluginDetailsViewerSelection(model: PluginDetailsViewerChoiceModel | null | undefined) {
    const [pending, setPending] = React.useState(false);
    const selectCandidate = React.useCallback(async (candidate: PluginDetailsViewerChoice) => {
        if (!model || pending || candidate.disabled || candidate.selected) return;
        setPending(true);
        try {
            await model.selectCandidate(candidate.id);
        } catch {
            // The file-opening owner handles selection failures.
        } finally {
            setPending(false);
        }
    }, [model, pending]);
    return { pending, selectCandidate };
}

export function usePluginDetailsViewerChoiceMenu(model: PluginDetailsViewerChoiceModel | null | undefined): readonly PageHeaderMenuAction[] {
    const { pending, selectCandidate } = usePluginDetailsViewerSelection(model);
    return model?.candidates.map(candidate => ({
        id: `viewer:${candidate.id}`,
        testID: `file-menu-viewer:${candidate.id}`,
        category: 'viewer',
        icon: 'eye',
        title: candidate.label,
        subtitle: candidate.detail,
        checked: candidate.selected,
        disabled: pending || candidate.disabled,
        onSelect: () => selectCandidate(candidate),
    })) ?? EMPTY_VIEWER_MENU;
}

const EMPTY_VIEWER_MENU: readonly PageHeaderMenuAction[] = Object.freeze([]);
