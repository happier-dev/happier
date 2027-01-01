import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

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

const FilterMenu = React.memo(function FilterMenu({ testID, anyLabel, filter }: Readonly<{ testID: string; anyLabel: string; filter: VersionsFilter }>) {
    const [open, setOpen] = React.useState(false);
    const chosen = filter.choices.find((choice) => choice.id === filter.value)?.title;
    return (
        <DropdownMenu testID={testID} open={open} onOpenChange={setOpen} matchTriggerWidth={false} selectedId={filter.value ?? ''} items={[{ id: '', title: anyLabel }, ...filter.choices]}
            onSelect={(id) => { setOpen(false); filter.onChange(id || null); }}
            trigger={({ toggle }) => <RoundButton testID={testID} size="small" display="secondary" expanded={open} title={chosen ? `${filter.title}: ${chosen}` : filter.title} trailing={<Icon name="caret-down" size={12} />} onPress={toggle} />} />
    );
});

/** Search and filters above a long list of flags or tests. A filter with one choice isn't shown. */
export const VersionsToolbar = React.memo(function VersionsToolbar({ testID, query, onQueryChange, placeholder, anyLabel, filters }: Readonly<{
    testID: string;
    query: string;
    onQueryChange: (query: string) => void;
    /** What the search looks through, for its accessible name. */
    placeholder: string;
    anyLabel: string;
    filters: readonly VersionsFilter[];
}>) {
    const narrow = useNarrowPage();
    return (
        <View style={styles.root}>
            <CompactSearchField testID={`${testID}.search`} value={query} onChangeText={onQueryChange} placeholder={t('common.search')} accessibilityLabel={placeholder} style={narrow ? styles.searchNarrow : styles.search} />
            {filters.filter((filter) => filter.choices.length > 1).map((filter) => (
                <FilterMenu key={filter.id} testID={`${testID}.${filter.id}`} anyLabel={anyLabel} filter={filter} />
            ))}
            {query.trim() || filters.some((filter) => filter.value !== null) ? <View><TextLinkButton testID={`${testID}.clear`} label={t('visitorVersions.filterClear')} onPress={() => { onQueryChange(''); for (const filter of filters) filter.onChange(null); }} /></View> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, marginBottom: theme.space.s16 },
    search: { flexGrow: 0, flexShrink: 1, flexBasis: 240, minWidth: 160 },
    searchNarrow: { flexBasis: '100%' },
}));
