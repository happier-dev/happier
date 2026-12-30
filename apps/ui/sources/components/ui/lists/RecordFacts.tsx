import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierColumn, HappierColumns } from '@happier-dev/plugin-ui/presentation';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

export type RecordFact = Readonly<{
    key: string;
    label: string;
    value: string;
    /** An address, a prefix or an id: set in the mono face and selectable. */
    code?: boolean;
    /** The things the value counts, by name ("6 Actions": each one). */
    names?: readonly Readonly<{ key: string; label: string; icon?: IconName }>[];
    /** What the value means for the reader, one or two short sentences. */
    detail?: string;
    link?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
    testID?: string;
}>;

const FACT_MINIMUM_WIDTH_PX = 240;

/**
 * A record page's facts (DESIGN.md "Record pages are titled sections, not rows"): plain label over value in two columns,
 * one where there is no room for two. It goes inside its section's `ItemGroup surface="none"`.
 */
export const RecordFacts = React.memo(function RecordFacts(props: Readonly<{
    /** Each fact, or a component drawing one (`RecordFactColumn`) when the fact reads something of its own. */
    facts: readonly (RecordFact | React.ReactElement)[];
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    return (
        // Facts are read, not pressed: what follows them (a switch, Details) stands by its space, with no rule between.
        <SectionContentRow testID={props.testID} showDivider={false}>
            <HappierColumns columns={2} minColumnWidthPx={FACT_MINIMUM_WIDTH_PX} paddingHorizontal={0} paddingVertical={0}
                columnGap={theme.space.s24} rowGap={theme.space.s20}>
                {props.facts.map((fact) => React.isValidElement(fact) ? fact : <RecordFactColumn key={fact.key} fact={fact} />)}
            </HappierColumns>
        </SectionContentRow>
    );
});

/** One fact in its column: plain label over value, its names, detail and link. */
export const RecordFactColumn = React.memo(function RecordFactColumn(props: Readonly<{ fact: RecordFact }>) {
    const { theme } = useUnistyles();
    const { fact } = props;
    return (
        <HappierColumn>
            <View testID={fact.testID} style={styles.fact}>
                <Text style={styles.label}>{fact.label}</Text>
                <Text selectable={fact.code === true} style={fact.code ? styles.code : styles.value}>{fact.value}</Text>
                {fact.names && fact.names.length > 0 ? (
                    <View style={styles.names}>
                        {fact.names.map((name) => (
                            <View key={name.key} style={styles.name}>
                                {name.icon ? <Icon name={name.icon} size={14} color={theme.colors.text.secondary} /> : null}
                                <Text style={styles.nameText} numberOfLines={1}>{name.label}</Text>
                            </View>
                        ))}
                    </View>
                ) : null}
                {fact.detail ? <Text style={styles.detail}>{fact.detail}</Text> : null}
                {fact.link ? (
                    <TextLinkButton presentation="inline" testID={fact.link.testID} label={fact.link.label} onPress={fact.link.onPress} />
                ) : null}
            </View>
        </HappierColumn>
    );
});

const styles = StyleSheet.create((theme) => ({
    fact: { gap: theme.space.s2, alignItems: 'flex-start', minWidth: 0 },
    label: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    value: { ...Typography.variant('body'), ...Typography.default('medium'), color: theme.colors.text.primary },
    code: { ...Typography.variant('meta'), ...Typography.mono(), color: theme.colors.text.primary },
    detail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    names: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, marginVertical: theme.space.s4, maxWidth: '100%' },
    name: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, maxWidth: '100%',
        paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s2, borderRadius: 6, backgroundColor: theme.colors.surface.inset,
    },
    nameText: { ...Typography.variant('meta'), color: theme.colors.text.primary, flexShrink: 1 },
}));
