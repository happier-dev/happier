import * as React from 'react';
import type { HappierMarkdownEditorModeControl } from '@happier-dev/plugin-ui/presentation';

import { useMarkdownEditModeControlState } from '@/components/ui/markdown/editor/markdownEditModeControl';

import { MarkdownEditModeMenu } from './MarkdownEditModeMenu';

/**
 * A Markdown editor's Rich / Raw choice drawn away from the editor (a form footer), quiet. It shows the mode
 * the editor holding the same control publishes and switches it through that editor; nothing while no editor
 * offers the choice.
 */
export function MarkdownEditModeToggle(props: Readonly<{ control: HappierMarkdownEditorModeControl; testID?: string }>) {
    const state = useMarkdownEditModeControlState(props.control);
    if (!state) return null;
    return (
        <MarkdownEditModeMenu
            mode={state.mode}
            onChange={state.onChange}
            richEligible={state.richEligible}
            richDisabledReason={state.richDisabledReason}
            presentation="quiet"
            testID={props.testID}
        />
    );
}
