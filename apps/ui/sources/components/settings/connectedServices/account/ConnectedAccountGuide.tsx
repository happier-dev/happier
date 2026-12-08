import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/**
 * The first step's destination: the phrase it marks with brackets ("Create a key in [Cursor Dashboard → API Keys].")
 * is the link, so translations keep the phrase where their word order puts it. Without a mark the sentence stays plain.
 */
export function splitConsoleStep(step: string): Readonly<{ before: string; label: string; after: string }> | null {
    const match = /^([^[]*)\[([^\]]+)\](.*)$/s.exec(step);
    return match ? { before: match[1]!, label: match[2]!, after: match[3]! } : null;
}

/** A console title read as plain words: the destination marks are dropped. */
function stripConsoleMarks(text: string): string {
    const marked = splitConsoleStep(text);
    return marked ? `${marked.before}${marked.label}${marked.after}` : text;
}

/** The step that opens the console: only the destination is the link, inline, with the leaving-the-app glyph. */
function ConsoleStep(props: Readonly<{ step: string; wholeLine: boolean; linkLabel: string; onOpen: () => void }>) {
    const styles = stylesheet;
    // The mark wins wherever it is: a one-line title links only its destination too.
    const marked = splitConsoleStep(props.step);
    const link = (label: string) => (
        <TextLinkButton presentation="inline" label={label} trailingIcon="arrow-square-out"
            testID="connected-account-manual:open-console" onPress={props.onOpen} />
    );
    if (marked) return <Text style={styles.stepText}>{marked.before}{link(marked.label)}{marked.after}</Text>;
    if (props.wholeLine) return <Text style={styles.stepText}>{link(props.step)}</Text>;
    return <Text style={styles.stepText}>{props.step}{' '}{link(stripConsoleMarks(props.linkLabel))}</Text>;
}

/** How to create a credential, as its declaration says; presentation only, the owner still validates it. */
export type ConnectedAccountGuideContent = Readonly<{
    consoleUrl: string;
    /** The service the console belongs to, named by the field's link ("Create one on Vercel"). */
    service?: string;
    steps?: readonly string[];
    /** A one-line guide for a declaration without steps. */
    createKeyTitle?: string;
    /** What the credential must allow, per feature; listed under the steps, not numbered. */
    permissions?: readonly Readonly<{ feature: string; items: readonly string[] }>[];
    /** A value a step asks the person to paste at the provider (a redirect URL), offered to copy. */
    copyValue?: Readonly<{ label: string; value: string }>;
}>;

/**
 * Where the credential comes from, as one link beside its field's label (lab credentials crConnect "Create one on
 * Vercel ↗"): it opens the declared console, where the service's own steps are.
 */
export function ConnectedAccountGuideLink(props: Readonly<{ guide: ConnectedAccountGuideContent }>): React.ReactElement {
    const { guide } = props;
    return (
        <TextLinkButton presentation="inline" size="meta" tone="strong" trailingIcon="arrow-square-out"
            label={guide.service ? t('connectedServicesSettings.keyCreateOn', { service: guide.service }) : t('connectedServicesSettings.keyOpenConsole')}
            testID="connected-account-manual:open-console" onPress={() => openExternalUrl(guide.consoleUrl)} />
    );
}

/**
 * The guide at the head of a credential form (lab crGuide): numbered steps on the sheet's one left edge,
 * the first being the link to the console (with no steps, that link is the line), then the permissions.
 */
export function ConnectedAccountGuide(props: Readonly<{
    guide: ConnectedAccountGuideContent;
    /** The console is a link beside the field it fills ({@link ConnectedAccountGuideLink}): the steps stay with it. */
    stepsInLink?: boolean;
}>): React.ReactElement {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const { guide } = props;
    const steps = guide.steps?.length ? guide.steps : guide.createKeyTitle ? [guide.createKeyTitle] : [];
    return (
        <View style={styles.guide} testID="connected-account-manual:guide">
            {props.stepsInLink ? null : <View style={styles.steps} accessibilityRole="list">
                {(steps.length > 0 ? steps : [t('connectedServicesSettings.keyOpenConsole')]).map((step, index) => (
                    <View key={index} style={styles.step} testID={`connected-account-manual:step:${index}`}>
                        {steps.length > 1 ? <Text style={styles.stepNumber}>{index + 1}</Text> : null}
                        {index === 0 ? (
                            <ConsoleStep step={step} wholeLine={steps.length === 0 || step === guide.createKeyTitle}
                                linkLabel={guide.createKeyTitle ?? t('connectedServicesSettings.keyOpenConsole')}
                                onOpen={() => openExternalUrl(guide.consoleUrl)} />
                        ) : <Text style={styles.stepText}>{step}</Text>}
                    </View>
                ))}
            </View>}
            {guide.copyValue ? (
                <View style={styles.copy} testID="connected-account-manual:copy-value">
                    <Text style={styles.copyLabel}>{guide.copyValue.label}</Text>
                    <CopyValueField value={guide.copyValue.value} accessibilityLabel={guide.copyValue.label}
                        testID="connected-account-manual:copy-value:field" copyTestID="connected-account-manual:copy-value:copy" />
                </View>
            ) : null}
            {guide.permissions?.length ? (
                <View style={styles.permissions} testID="connected-account-manual:permissions">
                    <Text style={styles.permissionsTitle}>{t('connectedServicesSettings.keyPermissionsTitle')}</Text>
                    {/* Checklist rows on the steps' columns: the glyph where the numbers sit, the feature, its items beneath. */}
                    {guide.permissions.map((entry, index) => (
                        <View key={index} style={styles.step} testID={`connected-account-manual:permission:${index}`}>
                            <View style={styles.permissionGlyph}>
                                <Icon name="check" size={12} color={theme.colors.text.tertiary} />
                            </View>
                            <View style={styles.permissionText}>
                                <Text style={styles.permissionFeature}>{entry.feature}</Text>
                                <Text style={styles.permissionItems}>{entry.items.join(' · ')}</Text>
                            </View>
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // One guide owns the steps-to-copy rhythm and its spacing before the next field.
    guide: { gap: theme.space.s24, paddingBottom: theme.space.s6 },
    steps: { gap: theme.space.s4 },
    step: { flexDirection: 'row', gap: theme.space.s8 },
    // Steps read at the sheet's body size, like the rows under them (owner 2026-11-11).
    stepNumber: { ...Typography.variant('body'), color: theme.colors.text.tertiary, minWidth: theme.space.s12, fontVariant: ['tabular-nums'] },
    stepText: { ...Typography.variant('body'), color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
    permissions: { gap: theme.space.s6 },
    permissionsTitle: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.primary },
    permissionGlyph: { minWidth: theme.space.s12, paddingTop: theme.space.s2 },
    permissionText: { flex: 1, minWidth: 0 },
    permissionFeature: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.primary },
    permissionItems: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    copy: { gap: theme.space.s4 },
    copyLabel: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
