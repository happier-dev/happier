import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { readCheckDays, type CheckCare, type CheckPreview, type CheckSide, type CheckUnit } from './viewCheck';

const READINGS = [1, 2, 3] as const;
const MORE_READINGS = [4, 5, 7, 10] as const;

/** Every wait there is to choose, with how often it would have told you. */
export function useCareAnswers(preview: CheckPreview | null, unit: CheckUnit, side: CheckSide, limit: number | null, care: CheckCare) {
    return React.useMemo(() => [...new Set([...READINGS, ...MORE_READINGS, care.readings])].sort((a, b) => a - b).map(readings => ({ readings, id: String(readings),
        title: readings === 1 ? t('viewChecks.atOnce') : t('viewChecks.inARow', { count: readings, unit }),
        count: limit === null || preview === null ? null : readCheckDays(preview, side, limit, { ...care, readings }).told.length })), [preview, side, limit, care, unit]);
}

/** "For how long": each answer says how often it would have told you. Longer waits stand behind More. */
export function CheckCareFields(props: Readonly<{
    preview: CheckPreview;
    unit: CheckUnit;
    side: CheckSide;
    limit: number | null;
    care: CheckCare;
    phone: boolean;
    onChange: (care: CheckCare) => void;
}>) {
    const styles = stylesheet;
    const { preview, unit, side, limit, care, onChange } = props;
    const [open, setOpen] = React.useState(false);
    const all = useCareAnswers(preview, unit, side, limit, care);
    const stands = (list: readonly number[]) => all.filter(({ readings }) => list.includes(readings));
    const answers = { tiles: stands([...READINGS, care.readings]), more: stands(MORE_READINGS) };
    const choose = (id: string | null) => { if (id !== null) onChange({ ...care, readings: Number(id) }); };
    return <View testID="view-check.care" style={styles.part}>
        <View style={styles.head}>
            <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.howLong')}</Text>
            <DropdownMenu testID="view-check.more" open={open} onOpenChange={setOpen} matchTriggerWidth={false} selectedId={String(care.readings)}
                items={answers.more.map(({ id, title, count }) => ({ id, title, ...(count === null ? {} : { subtitle: t('viewChecks.toldTimes', { count }) }) }))}
                onSelect={id => { setOpen(false); choose(id); }}
                trigger={({ toggle }) => <TextLinkButton testID="view-check.more" size="meta" label={t('viewChecks.more')} trailingIcon="caret-down" expanded={open} onPress={toggle} />} />
        </View>
        <SelectionTiles options={answers.tiles.map(({ id, title, count }) => ({ id, title, subtitle: count === null ? undefined : t('viewChecks.times', { count }) }))}
            value={String(care.readings)} onChange={choose} accessibilityLabel={t('viewChecks.howLong')} testIdPrefix="view-check.readings" selectionMark="outline"
            minimumColumns={3} minimumTileWidth={96} density="compact" tileGap="tight" tileWidths={props.phone && answers.tiles.length === READINGS.length ? 'words' : 'equal'} />
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    part: { gap: theme.space.s8, marginTop: theme.space.s8 },
    head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s12 },
}));
