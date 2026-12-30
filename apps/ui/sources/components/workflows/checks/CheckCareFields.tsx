import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { readTypedLimit } from './checkFormat';
import { isSecondLimitFurther, readCheckTellings, type CheckCare, type CheckPreview, type CheckSide, type ViewCheckSource } from './viewCheck';

const READINGS = [1, 2, 3] as const;

/** "For how long": each answer says how often it would have told you. What few need waits behind More. */
export function CheckCareFields(props: Readonly<{
    preview: CheckPreview;
    granularity: ViewCheckSource['granularity'];
    side: CheckSide;
    limit: number | null;
    care: CheckCare;
    phone: boolean;
    onChange: (care: CheckCare) => void;
}>) {
    const styles = stylesheet;
    const { preview, granularity, side, limit, care, onChange } = props;
    const secondTooClose = limit !== null && care.secondLimit !== null && !isSecondLimitFurther(side, limit, care.secondLimit);
    const [chosenMore, setMore] = React.useState(care.atLeast !== null || care.secondLimit !== null);
    // What has to be put right stays in sight.
    const more = chosenMore || secondTooClose;
    const unit = granularity === 'hour' || granularity === 'day' || granularity === 'week' ? granularity : 'reading';
    const counted = care.atLeast !== null || preview.series.periods.some(period => period.sampleCount !== undefined);
    const options = React.useMemo(() => [...new Set([...READINGS, care.readings])].map(readings => ({ id: String(readings),
        title: readings === 1 ? t('viewChecks.atOnce') : t('viewChecks.inARow', { count: readings, unit }),
        subtitle: limit === null ? undefined : t('viewChecks.times', { count: readCheckTellings(preview, side, limit, { ...care, readings }).length }) })),
    [preview, side, limit, care, unit]);
    const commit = (key: 'atLeast' | 'secondLimit') => (text: string) => {
        const typed = readTypedLimit(text);
        // A count of nothing asks for nothing.
        onChange({ ...care, [key]: key === 'atLeast' && !typed ? null : typed });
    };
    return <View testID="view-check.care" style={styles.part}>
        <View style={styles.head}>
            <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.howLong')}</Text>
            <TextLinkButton testID="view-check.more" size="meta" label={t(more ? 'viewChecks.less' : 'viewChecks.more')} trailingIcon={more ? 'caret-up' : 'caret-down'} expanded={more} onPress={() => setMore(!more)} />
        </View>
        <SelectionTiles options={options} value={String(care.readings)} onChange={id => { if (id !== null) onChange({ ...care, readings: Number(id) }); }}
            accessibilityLabel={t('viewChecks.howLong')} testIdPrefix="view-check.readings" selectionMark="outline" minimumColumns={3} minimumTileWidth={96} density={props.phone ? 'compact' : 'regular'} />
        {more ? <FieldCardRowsContext.Provider value>
            <FieldValueItem testID="view-check.second" fieldTestID="view-check.second.field" title={t('viewChecks.secondLimit')}
                subtitle={t('viewChecks.secondLimitLine')} accessoryLayout="stacked"
                error={secondTooClose ? t('viewChecks.secondLimitCloser') : null}
                value={care.secondLimit === null ? '' : String(care.secondLimit)} kind="decimal" signed
                allowEmpty placeholder={t('viewChecks.noSecondLimit')} onCommit={commit('secondLimit')} />
            {counted ? <FieldValueItem testID="view-check.at-least" fieldTestID="view-check.at-least.field" title={t('viewChecks.atLeast')}
                subtitle={t('viewChecks.atLeastLine')} accessoryLayout="stacked"
                value={care.atLeast === null ? '' : String(care.atLeast)} kind="integer"
                allowEmpty placeholder={t('viewChecks.noLeast')} onCommit={commit('atLeast')} /> : null}
        </FieldCardRowsContext.Provider> : null}
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    part: { gap: theme.space.s12, marginTop: theme.space.s8 },
    head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s12 },
}));
