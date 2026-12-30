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
    const answers = React.useMemo(() => {
        const answer = (readings: number) => ({ id: String(readings), title: readings === 1 ? t('viewChecks.atOnce') : t('viewChecks.inARow', { count: readings, unit }),
            count: limit === null ? null : readCheckDays(preview, side, limit, { ...care, readings }).told.length });
        return { tiles: [...new Set([...READINGS, care.readings])].map(answer), more: MORE_READINGS.map(answer) };
    }, [preview, side, limit, care, unit]);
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
