import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';

const stylesheet = StyleSheet.create((theme) => ({
    disclosure: {
        width: '100%',
        marginTop: theme.space.s8,
    },
    header: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
        justifyContent: 'center',
        borderRadius: 10,
    },
    headerPressed: {
        backgroundColor: theme.colors.surface.pressed,
    },
    headerTitle: {
        color: theme.colors.text.primary,
    },
    headerSubtitle: {
        marginTop: theme.space.s2,
        color: theme.colors.text.secondary,
    },
    body: {
        width: '100%',
        paddingHorizontal: theme.space.s16,
        paddingBottom: 14,
    },
    warning: {
        color: theme.colors.text.secondary,
        lineHeight: 18,
    },
    link: {
        marginTop: theme.space.s10,
    },
    linkAction: {
        marginStart: FIELD_BOX_METRICS.triggerGapPx,
    },
    actions: {
        marginTop: theme.space.s12,
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
}));

const readOnly = () => {};

export const PairingLinkDisclosure = React.memo(function PairingLinkDisclosure(props: Readonly<{
    testIDPrefix: string;
    link?: string;
    /** The Home this link belongs to; copying follows its Account. Left out where no Home is chosen yet. */
    homeProfileId?: string;
    children?: React.ReactNode;
    /** Opened from elsewhere (Approve's ways row): the body only, without its own Details header. */
    open?: boolean;
}>) {
    const styles = stylesheet;
    const [ownExpanded, setExpanded] = React.useState(false);
    const controlled = props.open !== undefined;
    const expanded = controlled ? props.open === true : ownExpanded;
    const writeClipboard = useClipboardWrite(props.homeProfileId, { enabled: expanded });
    const copyFeedback = useHappierCopyFeedback();

    return (
        <View testID={`${props.testIDPrefix}-disclosure`} style={styles.disclosure}>
            {controlled ? null : <HappierPressable
                testID={`${props.testIDPrefix}-details`}
                accessibilityRole="button"
                expanded={expanded}
                accessibilityLabel={`${t('common.details')}. ${t('connect.showPairingLink')}`}
                onPress={() => setExpanded((current) => !current)}
                style={(state) => [styles.header, state.pressed ? styles.headerPressed : null]}
            >
                <Text style={styles.headerTitle}>{t('common.details')}</Text>
                <Text style={styles.headerSubtitle}>{t('connect.showPairingLink')}</Text>
            </HappierPressable>}
            {expanded ? <View testID={props.testIDPrefix} style={styles.body}>
                <Text style={styles.warning}>{t('connect.pairingLinkSecurityWarning')}</Text>
                {props.link ? (
                    <>
                        <View style={styles.link}>
                            <FieldTextInput
                                testID={`${props.testIDPrefix}-value`}
                                accessibilityLabel={t('connect.showPairingLink')}
                                value={props.link}
                                onChangeText={readOnly}
                                editable={false}
                                monospace
                                trailing={
                                    <View style={styles.linkAction}>
                                        <RoundButton
                                            testID={`${props.testIDPrefix}-copy`}
                                            size="small"
                                            title={t('common.copy')}
                                            display="inverted"
                                            action={async () => {
                                                const copied = await writeClipboard(props.link!);
                                                if (!copied) {
                                                    await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
                                                    return;
                                                }
                                                copyFeedback.markCopied();
                                            }}
                                        />
                                    </View>
                                }
                            />
                        </View>
                        <CopiedPill
                            visible={copyFeedback.isCopied()}
                            testID={`${props.testIDPrefix}-copy-feedback`}
                        />
                    </>
                ) : null}
                {props.children ? <View style={styles.actions}>{props.children}</View> : null}
            </View> : null}
        </View>
    );
});
