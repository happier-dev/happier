import * as React from 'react';
import { View } from 'react-native';

import { ComposerKeyboardScrollInset } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardScrollInset';
import { AgentContentView } from '@/components/sessions/transcript/AgentContentView';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

/**
 * A conversation beside the Session's own (a Run, a helper, a task's transcript): what is read, then its
 * composer. It stands on the Session's composer frame, so the phone's bottom bar and the keyboard are cleared
 * there, with a composer or without one. What is inside has nothing left to clear; a page mounted inside
 * another such frame says so with `cleared` and only stacks its parts.
 */
export function ConversationDetailsFrame(props: Readonly<{
    composer?: React.ReactNode;
    cleared?: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    if (props.cleared) return <View style={{ flex: 1, minHeight: 0 }}>{props.children}{props.composer}</View>;
    return (
        <AgentContentView
            content={(
                <SessionCockpitBottomChromeHeightContext.Provider value={0}>
                    <View style={{ flex: 1, minHeight: 0 }}>
                        {props.children}
                        {/* On a device the composer floats over the page; the page ends above it. */}
                        <ComposerKeyboardScrollInset />
                    </View>
                </SessionCockpitBottomChromeHeightContext.Provider>
            )}
            input={props.composer}
        />
    );
}
