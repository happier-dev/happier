import React from 'react';
import { View } from 'react-native';
import { HappierPressable, happierFocusRingStyle } from '@happier-dev/plugin-ui/presentation';
import { BaseModal } from './BaseModal';
import { AlertModalConfig, ConfirmModalConfig } from '../types';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { FactRows } from '@/components/ui/text/FactRows';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { ModalCardFrame } from './card/ModalCardFrame';
import { ModalChoiceRow } from './card/ModalChoiceRow';
import { ModalCommands } from './ModalCommands';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { RowStatusLine } from '@/components/ui/status/RowStatusLine';


interface WebAlertModalProps {
    config: AlertModalConfig | ConfirmModalConfig;
    onClose: () => void;
    onConfirm?: (confirmed: boolean, checked?: boolean) => void;
    showBackdrop?: boolean;
    /** False while the dialog leaves; the host unmounts it once the exit has played. */
    visible?: boolean;
    zIndexBase?: number;
    /** Hears the dialog leave the screen, so its host drops it then. */
    onExited?: () => void;
}

const stylesheet = StyleSheet.create((theme) => ({
    content: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s20,
        paddingBottom: theme.space.s16,
        // Stretch, not centre: a centred text item sizes to its longest word, so an unbroken token
        // (a path, an id) would overflow the card. The text itself stays centred.
        alignItems: 'stretch',
    },
    title: {
        textAlign: 'center',
        color: theme.colors.text.primary,
        marginBottom: theme.space.s4,
    },
    message: {
        textAlign: 'center',
        color: theme.colors.text.primary,
        marginTop: theme.space.s4,
    },
    link: {
        alignSelf: 'center',
        marginTop: theme.space.s4,
    },
    irreversibleText: {
        color: theme.colors.state.warning.textForeground,
    },
    // The option is its own inset panel: a left-aligned checkbox and its copy read as one control under the centred
    // message, not as text that lost its alignment (DR4 D25).
    toggle: {
        marginTop: theme.space.s12,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    toggleCopy: {
        flex: 1,
        gap: theme.space.s4,
    },
    // Every text in the card names its ink: an unstyled label keeps the host's default (black), unreadable on a dark card.
    toggleLabel: {
        color: theme.colors.text.primary,
    },
    toggleDescription: {
        color: theme.colors.text.secondary,
    },
    failure: {
        marginTop: theme.space.s12,
    },
    factGroup: {
        marginTop: theme.space.s16,
        gap: theme.space.s4,
    },
    factGroupHeading: {
        color: theme.colors.text.primary,
    },
    factGroupEmpty: {
        color: theme.colors.text.secondary,
    },
    // The choices are full-bleed rows, so the card's footer adds no margin of its own around them.
    choiceFooter: {
        paddingHorizontal: 0,
        paddingVertical: 0,
    },
    facts: {
        marginTop: theme.space.s12,
    },
    // Everybody the choice affects stands in one inset panel, as the toggle's option does.
    people: {
        marginTop: theme.space.s12,
        padding: theme.space.s12,
        gap: theme.space.s8,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    note: {
        marginTop: theme.space.s12,
        textAlign: 'center',
        color: theme.colors.text.secondary,
    },
    peopleLabel: {
        color: theme.colors.text.secondary,
    },
    laterPeopleLabel: {
        marginTop: theme.space.s8,
    },
    person: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    personWords: {
        flex: 1,
    },
    personName: {
        color: theme.colors.text.primary,
    },
    personDetail: {
        color: theme.colors.text.secondary,
    },
}));

export function WebAlertModal({ config, onClose, onConfirm, showBackdrop = true, visible = true, zIndexBase, onExited }: WebAlertModalProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const isConfirm = config.type === 'confirm';
    const [checked, setChecked] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [confirming, attemptConfirm] = useHappyAction(async (selected: boolean) => {
        if (config.type !== 'confirm' || !onConfirm) return;
        try {
            await config.beforeConfirm?.();
        } catch (error) {
            // The decision stays open with its reason; nothing settled, so Try again runs the same operation.
            if (!config.describeFailure) throw error;
            setFailure(config.describeFailure(error));
            return;
        }
        if (config.toggle) onConfirm(true, selected);
        else onConfirm(true);
    });

    const handleButtonPress = (buttonIndex: number) => {
        if (confirming) return;
        if (isConfirm && onConfirm) {
            if (buttonIndex === 1 && config.beforeConfirm) return attemptConfirm(checked);
            if (config.toggle) onConfirm(buttonIndex === 1, checked);
            else onConfirm(buttonIndex === 1);
            return;
        }
        if (!isConfirm && config.buttons?.[buttonIndex]?.onPress) {
            config.buttons[buttonIndex].onPress!();
        }
        onClose();
    };

    // Escape and the hardware Back dismiss the card without a button press. An alert settles that through
    // its cancel choice, as the native alert does, so whoever awaits the decision (an unsaved-changes guard)
    // is released instead of waiting on a card that is gone. A confirm settles its dismissal in the provider.
    const handleDismiss = () => {
        if (confirming) return;
        if (!isConfirm) {
            config.buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        }
        onClose();
    };

    const buttons = isConfirm
        ? [
            { text: config.cancelText || t('common.cancel'), style: 'cancel' as const },
            { text: failure ? t('common.retry') : config.confirmText || t('common.ok'),
                style: config.destructive ? 'destructive' as const : 'default' as const }
        ]
        : (config.buttons && config.buttons.length > 0)
            ? config.buttons
            : [{ text: t('common.ok'), style: 'default' as const }];

    const resolveButtonTestId = (index: number): string => {
        if (isConfirm) {
            if (index === 0) return 'web-modal-cancel';
            if (index === 1) return 'web-modal-confirm';
        }
        return `web-modal-button-${index}`;
    };

    // One group per subject has no natural end: the words scroll and the choices stay in reach under them.
    const wordsScroll = isConfirm && config.factGroups !== undefined;
    const choices = (invokeChoice: (index: number) => void) => (
        <ModalChoiceRow choices={buttons.map((button, index) => ({
            text: button.text,
            testID: resolveButtonTestId(index),
            disabled: confirming,
            role: button.style === 'cancel' || button.style === 'destructive' ? button.style
                : 'quiet' in button && button.quiet ? 'quiet' : 'default',
            onPress: () => invokeChoice(index),
        }))} />
    );

    return <ModalCommands bridge={config.commandBridge} commands={[
        ...buttons.map((button, index) => ({ key: `button:${index}`, title: button.text,
            invoke: () => handleButtonPress(index) })),
        { key: 'dismiss', title: t('common.close'), invoke: handleDismiss },
    ]}>{invoke => (
        <BaseModal
            visible={visible}
            onExited={onExited}
            onClose={() => { void invoke('dismiss'); }}
            accessibilityLabel={config.accessibilityLabel ?? config.title}
            closeOnBackdrop={false}
            showBackdrop={showBackdrop}
            zIndexBase={zIndexBase}
            focusReturnRef={config.focusReturnRef}
            scrollHost={wordsScroll ? 'body' : 'overlay'}
        >
            <ModalCardFrame dimensions={{ width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, maxHeightRatio: wordsScroll ? 0.7 : 0.48 }}
                {...(wordsScroll ? { scrollHost: 'bounded' as const, bodyScroll: 'auto' as const, footerStyle: styles.choiceFooter,
                    footer: choices(index => { void invoke(`button:${index}`); }) } : {})}>
                <View style={styles.content}>
                    <Text variant="heading" style={styles.title}>
                        {config.title}
                    </Text>
                    {isConfirm && config.messageParagraphs ? config.messageParagraphs.map((paragraph, index) => (
                        <React.Fragment key={index}>
                            <Text variant="body" emphasis={paragraph.irreversible ? 'semiBold' : undefined} style={[
                                styles.message,
                                paragraph.irreversible ? styles.irreversibleText : null,
                            ]}>
                                {paragraph.text}
                            </Text>
                            {paragraph.link ? <View style={styles.link}>
                                <TextLinkButton label={paragraph.link.label} onPress={paragraph.link.onPress} />
                            </View> : null}
                        </React.Fragment>
                    )) : config.message ? (
                        <Text variant="body" style={styles.message}>
                            {config.message}
                        </Text>
                    ) : null}
                    {isConfirm && config.toggle ? (
                        <HappierPressable
                            testID="web-modal-confirm-toggle"
                            accessibilityRole="checkbox"
                            accessibilityLabel={config.toggle.label}
                            accessibilityHint={config.toggle.description}
                            checked={checked}
                            disabled={confirming}
                            onPress={() => setChecked(value => !value)}
                            style={({ focused }) => [styles.toggle, happierFocusRingStyle({ visible: focused, color: theme.colors.border.focus })]}
                        >
                            <SelectionCheckGlyph state={checked ? 'checked' : 'unchecked'} />
                            <View style={styles.toggleCopy}>
                                <Text variant="label" style={styles.toggleLabel}>{config.toggle.label}</Text>
                                {config.toggle.description ? (
                                    <Text variant="body" style={styles.toggleDescription}>{config.toggle.description}</Text>
                                ) : null}
                            </View>
                        </HappierPressable>
                    ) : null}
                    {failure ? (
                        <View style={styles.failure}>
                            <RowStatusLine tone="bad" text={failure} numberOfLines={3} testID="web-modal-failure" />
                        </View>
                    ) : null}
                    {isConfirm && config.facts && config.facts.length > 0 ? (
                        <FactRows facts={config.facts} values={config.factValues} style={styles.facts} />
                    ) : null}
                    {isConfirm && config.factGroups?.map(group => (
                        <View key={group.id} style={styles.factGroup}>
                            <Text variant="body" emphasis="semiBold" style={styles.factGroupHeading}>{group.heading}</Text>
                            {group.facts.length > 0 ? <FactRows facts={group.facts} values={config.factValues} />
                                : <Text variant="body" style={styles.factGroupEmpty}>{group.emptyText}</Text>}
                        </View>
                    ))}
                    {isConfirm && config.people && config.people.length > 0 ? (
                        <View style={styles.people}>
                            {config.people.map((group, index) => (
                                <React.Fragment key={group.label}>
                                    <Text variant="meta" emphasis="semiBold" style={[styles.peopleLabel, index > 0 ? styles.laterPeopleLabel : null]}>{group.label}</Text>
                                    {group.people.map(person => (
                                        <View key={person.id} style={styles.person}>
                                            <Avatar id={person.id} size={26} />
                                            <View style={styles.personWords}>
                                                <Text variant="body" emphasis="semiBold" style={styles.personName}>{person.name}</Text>
                                                {person.detail ? <Text variant="meta" style={styles.personDetail}>{person.detail}</Text> : null}
                                            </View>
                                        </View>
                                    ))}
                                </React.Fragment>
                            ))}
                        </View>
                    ) : null}
                    {isConfirm && config.note ? <Text variant="meta" style={styles.note}>{config.note}</Text> : null}
                </View>

                {wordsScroll ? null : choices(index => { void invoke(`button:${index}`); })}
            </ModalCardFrame>
        </BaseModal>
    )}</ModalCommands>;
}

export { ModalCardFrame } from './card/ModalCardFrame';
