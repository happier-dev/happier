import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

/** The "…" at the top right of one question (lab agents-at-work-1227): what else can be done with it than answer it. */
export const QuestionMenu = React.memo(function QuestionMenu(props: Readonly<{
    /** Missing where nobody can be asked: then only dismissing is left. */
    onAsk?: () => void;
    onDismiss: () => void;
    disabled: boolean;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const ink = theme.colors.text.secondary;
    const items = React.useMemo<DropdownMenuItem[]>(() => open ? [
        ...(props.onAsk ? [{
            id: 'ask',
            testID: 'ask-user-question.ask-somebody',
            title: t('askSomebody.open'),
            subtitle: t('askSomebody.openDescription'),
            icon: <Icon name="users" size={16} color={ink} />,
        }] : []),
        {
            id: 'dismiss',
            testID: 'ask-user-question.menu-dismiss',
            title: t('tools.askUserQuestion.dismiss'),
            subtitle: t('askSomebody.dismissDescription'),
            icon: <Icon name="x" size={16} color={ink} />,
            disabled: props.disabled,
        },
    ] : [], [ink, open, props.disabled, props.onAsk]);
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={items}
            onSelect={id => { if (id === 'ask') props.onAsk?.(); else props.onDismiss(); }}
            search={false}
            matchTriggerWidth={false}
            maxWidthCap={320}
            placement="bottom"
            popoverAnchorAlign="end"
            popoverAccessibilityLabel={t('askSomebody.more')}
            trigger={({ toggle }) => (
                <IconButton
                    testID="ask-user-question.menu"
                    iconName="dots-three"
                    variant="plain"
                    accessibilityLabel={t('askSomebody.more')}
                    hasPopup="menu"
                    expanded={open}
                    onPress={toggle}
                />
            )}
        />
    );
});
