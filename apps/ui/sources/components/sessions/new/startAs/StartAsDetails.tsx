import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';

import { Link } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { StartAsFact, StartAsListRow } from './startAsPickerTypes';
import { useStartAccountUsage } from './useStartAccountUsage';

type FactsProps = Readonly<{ facts: ReadonlyArray<StartAsFact>; testID?: string }>;

/** The facts of a start ("Sets", "From your composer"), in columns: one owner draws facts, `HappierMetadata`. */
export function StartAsFacts(props: FactsProps) {
    const named = props.facts.find((fact) => fact.usageOf)?.usageOf;
    return named ? <FactsWithUsage {...props} of={named} /> : <FactColumns {...props} />;
}

/** Only a start that names an account of the person's own looks at the usage in hand. */
function FactsWithUsage(props: FactsProps & Readonly<{ of: NonNullable<StartAsFact['usageOf']> }>) {
    const usage = useStartAccountUsage(props.of.account, props.of.serverId, props.of.modelId);
    const { value, asOf } = usage ?? {};
    const facts = React.useMemo(() => value === undefined ? props.facts : props.facts.flatMap((fact): StartAsFact[] => fact.usageOf
        ? [fact, { id: 'accountUsage', label: t('instrument.quota.popoverTitle'), value, source: asOf }] : [fact]), [asOf, props.facts, value]);
    return <FactColumns facts={facts} testID={props.testID} />;
}

function FactColumns(props: FactsProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const styles = stylesheet;
    const entries = React.useMemo(() => props.facts.map((fact) => ({
        label: fact.label,
        value: fact.value,
        description: fact.source,
        valueContent: fact.full ? (
            <Tooltip label={fact.full} accessibilityLabel={`${fact.value}, ${fact.full}`}>
                <Text style={styles.factValueText}>{fact.value}</Text>
            </Tooltip>
        ) : undefined,
        labelContent: fact.glyph ? (
            <View style={styles.factLabel}>
                <View style={styles.factGlyph}>{fact.glyph}</View>
                <Text style={styles.factLabelText}>{fact.label}</Text>
            </View>
        ) : undefined,
        testID: props.testID ? `${props.testID}:${fact.id}` : undefined,
    })), [props.facts, props.testID, styles]);
    return <CorePluginUiPresentationScope inherit><HappierMetadata presentation="columns" theme={pluginTheme} entries={entries} testID={props.testID} /></CorePluginUiPresentationScope>;
}

/** What a start with this row applies: everything with its source once it is chosen, before that what the composer adds. */
export function StartAsRowFacts(props: Readonly<{
    row: StartAsListRow;
    composerFacts: ReadonlyArray<StartAsFact>;
    startFacts?: ReadonlyArray<StartAsFact>;
    testID: string;
}>) {
    const { row, startFacts } = props;
    // A Preset of your own is one list of its setup; a Crew, a Role and the plain default add to what the composer says.
    const startsWith = row.details.startsWith ?? [];
    const own = startsWith.length > 0;
    const sets = [...(row.details.setsFactIds ?? []), ...startsWith.map((fact) => fact.id)];
    // The whole start of a chosen Preset already says what it sets, and what a hand choice replaced in it.
    const facts = startFacts && row.kind === 'preset' ? startFacts
        : [...startsWith, ...(startFacts ?? props.composerFacts).filter((fact) => !sets.includes(fact.id))];
    if (facts.length === 0) return null;
    // "From your composer" already says whose choice these are; only another source is named there.
    const shown = own ? facts : facts.map((fact) => fact.chosenHere ? { ...fact, source: undefined } : fact);
    return (
        <View style={stylesheet.facts}>
            <Text style={stylesheet.sectionTitle}>{t(own ? 'newSession.startAs.startsWith' : 'newSession.startAs.fromComposer')}</Text>
            <StartAsFacts facts={shown} testID={props.testID} />
        </View>
    );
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
    /** The step's own band already names the row. */
    titled?: boolean;
}>) {
    const styles = stylesheet;
    const { row, startFacts, titled = true } = props;
    return (
        <ScrollView testID={`start-as-details:${row.kind}:${row.id}`} contentContainerStyle={styles.body}>
            {titled || row.unavailable || row.details.description ? <View style={styles.head}>
                {titled ? <View style={styles.titleLine}>
                    <View style={styles.mark}>{row.mark}</View>
                    <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{row.title}</Text>
                </View> : null}
                {row.unavailable ? <Text style={styles.unavailable}>{row.unavailable.reason}</Text> : null}
                {row.unavailable?.settingsLink ? <Link href={row.unavailable.settingsLink.href} style={styles.settingsLink} testID="start-as-project-crew-settings">
                    {row.unavailable.settingsLink.label}
                </Link> : null}
                {row.details.description ? <Text style={styles.description}>{row.details.description}</Text> : null}
            </View> : null}
            {row.details.sections.map((section) => (
                <View key={section.id} style={styles.section}>
                    {section.title ? <Text style={styles.sectionTitle}>{section.title}</Text> : null}
                    {section.content}
                </View>
            ))}
            <StartAsRowFacts row={row} composerFacts={props.composerFacts} startFacts={startFacts}
                testID={startFacts ? 'start-as-details.start' : 'start-as-details.composer'} />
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
    facts: {
        gap: theme.space.s8,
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
    factValueText: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    factLabelText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
