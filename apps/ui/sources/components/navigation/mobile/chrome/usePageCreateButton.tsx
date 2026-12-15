import * as React from 'react';

import { IconButton } from '@/components/ui/buttons/IconButton';

import { usePublishPageCreateAction, type PageCreateAction } from './pageCreateAction';

/**
 * A list's create action as its header "+", also lent to the phone bar's "+". The page (or rail) calls this itself
 * and draws the plain element it returns: a phone header folds that element into a row of its "⋯" and never mounts
 * it, so nothing the action needs may live inside the button.
 */
export function usePageCreateButton(action: (PageCreateAction & Readonly<{ disabled?: boolean }>) | null): React.ReactElement | null {
    usePublishPageCreateAction(action?.disabled ? null : action);
    return action ? (
        <IconButton
            testID={action.testID}
            shortcutCommandId="session.new"
            iconName="plus"
            accessibilityLabel={action.label}
            tooltip={action.label}
            variant="plain"
            disabled={action.disabled}
            onPress={action.onPress}
        />
    ) : null;
}
