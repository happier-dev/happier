import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';

import { SentenceMenu } from './SentenceMenu';
import { useNarrowPage } from './useNarrowPage';

/** From this many on a list can be searched and filtered. */
export const MANY_VERSIONS = 7;

export type VersionsFilter = Readonly<{
    id: string;
    title: string;
    choices: readonly Readonly<{ id: string; title: string }>[];
    value: string | null;
    onChange: (value: string | null) => void;
}>;

/** Search and filters above a long list of flags or tests. A filter with one choice isn't shown. */
export const VersionsToolbar = React.memo(function VersionsToolbar({ testID, query, onQueryChange, placeholder, anyLabel, filters }: Readonly<{
    testID: string;
    query: string;
    onQueryChange: (query: string) => void;
    placeholder: string;
    anyLabel: string;
    filters: readonly VersionsFilter[];
}>) {
    const narrow = useNarrowPage();
    return (
        <View style={styles.root}>
            <CompactSearchField testID={`${testID}.search`} value={query} onChangeText={onQueryChange} placeholder={placeholder} style={narrow ? styles.searchNarrow : styles.search} />
            {filters.filter((filter) => filter.choices.length > 1).map((filter) => (
                <SentenceMenu key={filter.id} size="body" testID={`${testID}.${filter.id}`} label={filter.title} value={filter.choices.find((choice) => choice.id === filter.value)?.title ?? filter.title}
                    selectedId={filter.value ?? ''} items={[{ id: '', title: anyLabel }, ...filter.choices]} onSelect={(id) => filter.onChange(id || null)} />
            ))}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s16 },
    search: { flexGrow: 0, flexShrink: 1, flexBasis: 240, minWidth: 160 },
    searchNarrow: { flexBasis: '100%' },
}));
