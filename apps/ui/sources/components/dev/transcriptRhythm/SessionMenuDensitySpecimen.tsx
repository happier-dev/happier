import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import {
    composeSessionHeaderMenu,
    resolveSessionHeaderMenuCategoryTitles,
} from '@/components/sessions/actions/sessionHeaderMenuGroups';
import {
    buildTranscriptDensityMenuItem,
    readTranscriptDensityMenuSelection,
    useTranscriptDensityChoice,
} from '@/components/sessions/transcript/density/transcriptDensityChoice';
import { SESSION_ACTION_TOOL_CALLS_TOGGLE_ID } from '@/components/sessions/actions/sessionActionIds';
import { getSessionActionMetadata } from '@/components/sessions/actions/sessionActionMetadata';
import { t } from '@/text';

/** The Show tool calls row files where the header files it (its metadata owner names the group). */
const toolCallsGroup = getSessionActionMetadata(SESSION_ACTION_TOOL_CALLS_TOGGLE_ID)?.group ?? 'display';

/**
 * Dev-only: the session ⋯ menu's groups as the header composes them (#996), opened over a page: the density
 * row (the real menu item and writer) under Show tool calls, leading, then the open and session rows. Row titles are fixtures.
 */
export function SessionMenuDensitySpecimen() {
    const { theme } = useUnistyles();
    const choice = useTranscriptDensityChoice();
    const [open, setOpen] = React.useState(true);
    const iconColor = theme.colors.text.secondary;
    const items = React.useMemo(() => composeSessionHeaderMenu([
        { group: 'open', item: { id: 'open.log', title: 'Session log', icon: <Icon name="file-text" size={16} color={iconColor} /> } },
        { group: 'session', item: { id: 'session.unread', title: 'Mark as unread', icon: <Icon name="eye" size={16} color={iconColor} /> } },
        { group: toolCallsGroup, item: { id: SESSION_ACTION_TOOL_CALLS_TOGGLE_ID, title: 'Show tool calls', subtitle: 'Your default', checked: true,
            icon: <Icon name="list-bullets" size={16} color={iconColor} /> } },
        { group: 'display', item: buildTranscriptDensityMenuItem({ preference: choice.preference, autoDensity: choice.autoDensity,
            icon: <Icon name="list" size={16} color={iconColor} /> }) },
        { group: 'finish', item: { id: 'finish.archive', title: 'Archive', icon: <Icon name="archive" size={16} color={iconColor} /> } },
    ]), [choice.autoDensity, choice.preference, iconColor]);
    const categoryTitles = React.useMemo(() => resolveSessionHeaderMenuCategoryTitles(items), [items]);
    return (
        <View style={styles.container} testID="dev-session-menu-density">
            <View style={styles.trigger}>
                <DropdownMenu
                    open={open}
                    onOpenChange={setOpen}
                    items={items}
                    categoryTitles={categoryTitles}
                    showCategoryTitles
                    search={false}
                    onSelect={(id) => {
                        const preference = readTranscriptDensityMenuSelection(id);
                        if (preference) choice.setPreference(preference);
                    }}
                    trigger={({ toggle }) => <Text onPress={toggle}>{t('session.actionMenu.openA11y')}</Text>}
                />
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
        alignItems: 'flex-end',
        padding: theme.space.s16,
    },
    trigger: {
        alignSelf: 'flex-end',
    },
}));
