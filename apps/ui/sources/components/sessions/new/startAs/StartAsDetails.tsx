import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';

import { Link } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { StartAsFact, StartAsListRow } from './startAsPickerTypes';

/** A titled group of facts in a details body ("Sets", "From your composer"): one owner draws facts, `HappierMetadata`. */
export function StartAsFacts(props: Readonly<{ facts: ReadonlyArray<StartAsFact>; testID?: string }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const styles = stylesheet;
    const entries = React.useMemo(() => props.facts.map((fact) => ({
        label: fact.label,
        value: fact.value,
        description: fact.source,
        labelContent: fact.glyph ? (
            <View style={styles.factLabel}>
                <View style={styles.factGlyph}>{fact.glyph}</View>
                <Text style={styles.factLabelText}>{fact.label}</Text>
            </View>
        ) : undefined,
        testID: props.testID ? `${props.testID}:${fact.id}` : undefined,
    })), [props.facts, props.testID, styles]);
    return <CorePluginUiPresentationScope inherit><HappierMetadata theme={pluginTheme} entries={entries} testID={props.testID} /></CorePluginUiPresentationScope>;
}

/**
 * The details of one Start as row: who it is, what it does, what it sets, and what still comes from the composer.
 * One body for the details pane beside the list and the phone's details step.
 */
export function StartAsDetailsBody(props: Readonly<{
    row: StartAsListRow;
    composerFacts: ReadonlyArray<StartAsFact>;
    /** The chosen row only: everything this start applies, each value with its source. */
    startFacts?: ReadonlyArray<StartAsFact>;
}>) {
    const styles = stylesheet;
    const { row, startFacts } = props;
    // The whole start already says what a chosen Preset sets, and what a hand choice replaced in it.
    const wholeStart = startFacts !== undefined && row.kind === 'preset';
    const sets = new Set(wholeStart ? [] : row.details.setsFactIds ?? []);
    const facts = (startFacts ?? props.composerFacts).filter((fact) => !sets.has(fact.id));
    const sections = wholeStart ? row.details.sections.filter((section) => section.id !== 'sets') : row.details.sections;
    return (
        <ScrollView testID={`start-as-details:${row.kind}:${row.id}`} contentContainerStyle={styles.body}>
            <View style={styles.head}>
                <View style={styles.titleLine}>
                    <View style={styles.mark}>{row.mark}</View>
                    <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{row.title}</Text>
                </View>
                {row.unavailable ? <Text style={styles.unavailable}>{row.unavailable.reason}</Text> : null}
                {row.unavailable?.settingsLink ? <Link href={row.unavailable.settingsLink.href} style={styles.settingsLink} testID="start-as-project-crew-settings">
                    {row.unavailable.settingsLink.label}
                </Link> : null}
                {row.details.description ? <Text style={styles.description}>{row.details.description}</Text> : null}
            </View>
            {sections.map((section) => (
                <View key={section.id} style={styles.section}>
                    {section.title ? <Text style={styles.sectionTitle}>{section.title}</Text> : null}
                    {section.content}
                </View>
            ))}
            {facts.length > 0 ? (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>{t(startFacts ? 'newSession.startAs.startsWith' : 'newSession.startAs.fromComposer')}</Text>
                    <StartAsFacts facts={facts} testID={startFacts ? 'start-as-details.start' : 'start-as-details.composer'} />
                </View>
            ) : null}
        </ScrollView>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s14,
        paddingBottom: theme.space.s16,
        gap: theme.space.s20,
    },
    head: {
        gap: theme.space.s6,
    },
    titleLine: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    mark: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    title: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    description: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    unavailable: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    settingsLink: {
        ...Typography.variant('body'),
        color: theme.colors.text.link,
        textDecorationLine: 'underline',
    },
    section: {
        gap: theme.space.s4,
    },
    sectionTitle: {
        ...Typography.variant('meta', 'medium'),
        color: theme.colors.text.secondary,
    },
    factLabel: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    factGlyph: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    factLabelText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
