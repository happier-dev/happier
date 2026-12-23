import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SelectionListBackChip } from '@/components/ui/selectionList/SelectionListBackChip';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { RecordFacts } from '@/components/ui/lists/RecordFacts';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { ActionPickerItem } from './actionPickerCatalog';

/** One Action in full, over the list it came from (lab r5 `x-plugin`): what it does, where it comes from, what the Account says. */
export const ActionPickerDetails = React.memo(function ActionPickerDetails(props: Readonly<{
    testID: string;
    item: ActionPickerItem;
    category: string;
    accountAnswers?: React.ReactNode;
    backRef: React.ComponentProps<typeof SelectionListBackChip>['controlRef'];
    onBack: () => void;
}>) {
    const { item } = props;
    return (
        <View testID={props.testID} style={styles.cover}>
            <View style={styles.back}><SelectionListBackChip testID={`${props.testID}.back`} label={t('common.back')} controlRef={props.backRef} onPress={props.onBack} /></View>
            <ScrollView contentContainerStyle={styles.body}>
                <ListPresentationProvider value="page" pageInsets="contained">
                <View style={styles.head}>
                    <Text accessibilityRole="header" variant="title">{item.title}</Text>
                    {item.description ? <Text style={styles.description}>{item.description}</Text> : null}
                </View>
                <RecordFacts facts={[
                    { key: 'effect', label: t('actionPicker.effect'),
                        value: t(item.effect === 'reads' ? 'actionPicker.reads' : 'actionPicker.changes') + (item.risky ? ` · ${t('actionPicker.risky')}` : ''),
                        ...(item.personOnly ? { detail: t('actionPicker.personOnlyDetail') }
                            : item.someUsesInHappier ? { detail: t('actionPicker.someUsesInHappierDetail') } : {}) },
                    { key: 'from', label: t(item.category.startsWith('plugin:') ? 'actionPicker.fromPlugin' : 'actionPicker.category'), value: props.category },
                    { key: 'id', label: t('actionPicker.actionId'), value: item.id, code: true },
                ]} />
                {props.accountAnswers ? (
                    <View style={styles.section}>
                        <Text accessibilityRole="header" variant="label">{t('actionPicker.accountAnswers')}</Text>
                        {props.accountAnswers}
                    </View>
                ) : null}
                </ListPresentationProvider>
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    cover: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    back: { flexDirection: 'row', marginBottom: theme.space.s4 },
    body: { gap: theme.space.s20, paddingBottom: theme.space.s16 },
    head: { gap: theme.space.s4 },
    description: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    section: { gap: theme.space.s12 },
}));
