import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { WaysLook } from './WaysLook';

/** The look that comes by itself, once somebody set one up. */
export type WaysRepeating = Readonly<{
    /** "Every Thursday at 8:00" */
    summary: string;
    sources: string;
    on: boolean;
    pending: boolean;
    timeZone: string | null;
    nextAt: number | null;
    last: Readonly<{ at: number; title: string }> | null;
    onToggle: (on: boolean) => void;
    onChange: () => void;
}>;

/** The way in, in a Session's setup and among a Bot's automations. */
export function WaysToHelpRow({ onChoose, repeating }: Readonly<{ onChoose: () => void; repeating?: WaysRepeating | null }>) {
    const day = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit', timeZone: repeating?.timeZone ?? undefined });
    return <>
        <Item testID="ways-to-help-row" icon={<Icon name="eye" />} title={t('waysToHelp.find')} subtitle={t('waysToHelp.findBody')} showChevron={false}
            rightElement={<RoundButton testID="ways-to-help-choose" size="small" display="secondary" title={t('waysToHelp.choose')} onPress={onChoose} />} />
        {repeating ? <>
            {repeating.last || repeating.nextAt !== null ? <View style={styles.looks}>
                {repeating.last ? <WaysLook testID="ways-to-help-last" atMs={repeating.last.at} timeZone={repeating.timeZone} title={repeating.last.title} time={day(repeating.last.at)} /> : null}
                {repeating.nextAt !== null ? <WaysLook testID="ways-to-help-next" atMs={repeating.nextAt} timeZone={repeating.timeZone} title={t('waysToHelp.nextLook')} time={day(repeating.nextAt)} coming /> : null}
            </View> : null}
            <Item testID="ways-to-help-repeats" icon={<Icon name="calendar" />} title={repeating.summary} subtitle={t('waysToHelp.everyLook')} showChevron={false}
                rightElement={<Switch testID="ways-to-help-switch" accessibilityLabel={`${t('waysToHelp.everyLook')}, ${repeating.summary}`} value={repeating.on} disabled={repeating.pending} onValueChange={repeating.onToggle} />} />
            <Item testID="ways-to-help-where" icon={<Icon name="tray" />} title={t('waysToHelp.inPlaces', { sources: repeating.sources })} showChevron={false}
                rightElement={<RoundButton testID="ways-to-help-change" size="small" display="ghost" title={t('common.change')} onPress={repeating.onChange} />} />
        </> : null}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    looks: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s4 },
}));
