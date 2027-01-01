import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { StandingPermission } from './pausedPermissions';
import type { SavedSignIns } from './savedSignInNames';
import { useStandingPermissionRows, type StandingPermissionRow } from './useStandingPermissionRows';

type ChoiceProps = Readonly<{
    permissions: readonly StandingPermission[];
    signIns: SavedSignIns;
    lifetime: ServerAccountScopeLifetime | null;
    onAnswer: (permissionDigests: readonly string[] | null) => void;
}>;

/** What goes on with the next key: everything that works today is ticked, what was paused before isn't. */
export function StandingPermissionsChoice(props: CustomModalInjectedProps & ChoiceProps) {
    const { permissions, signIns, lifetime, onAnswer, onClose, setChrome } = props;
    const rows = useStandingPermissionRows(permissions, { lifetime, signIns });
    const [selected, setSelected] = React.useState<ReadonlySet<string>>(() => new Set(permissions.flatMap(
        ({ confirmable, paused, permissionDigest }) => confirmable && !paused ? [permissionDigest] : [])));
    const toggle = (digest: string) => setSelected(current => {
        const next = new Set(current);
        if (!next.delete(digest)) next.add(digest);
        return next;
    });
    const answer = React.useCallback((digests: readonly string[] | null) => {
        onAnswer(digests);
        onClose();
    }, [onAnswer, onClose]);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', footer: (
            <ModalCardFooterActions cancel={{ onPress: () => answer(null), testID: 'standing-permissions-cancel' }}>
                <RoundButton testID="standing-permissions-continue" size="normal" title={t('common.continue')}
                    onPress={() => answer([...selected])} />
            </ModalCardFooterActions>
        ) });
    }, [answer, selected, setChrome]);
    const working = rows.filter(({ permission }) => permission.confirmable && !permission.paused);
    const paused = rows.filter(({ permission }) => permission.confirmable && permission.paused);
    const ending = rows.filter(({ permission }) => !permission.confirmable);
    const choice = (row: StandingPermissionRow) => {
        const on = selected.has(row.key);
        return <Item key={row.key} testID={`standing-permission:${row.key}`} accessibilityRole="checkbox" accessibilityChecked={on}
            title={row.title} subtitle={row.subtitle} subtitleLines={0} showChevron={false}
            leftElement={<SelectionCheckGlyph state={on ? 'checked' : 'unchecked'} />} onPress={() => toggle(row.key)} />;
    };
    return (
        <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
            <View testID="standing-permissions" style={styles.body}>
                {working.length ? <ItemGroup header="none">{working.map(choice)}</ItemGroup> : null}
                {paused.length ? <ItemGroup title={t('standingPermissions.alreadyPaused')}>{paused.map(choice)}</ItemGroup> : null}
                {ending.length ? <ItemGroup title={t('standingPermissions.setUpAgainTitle')} description={t('standingPermissions.setUpAgainBody')}>
                    {ending.map(row => <Item key={row.key} testID={`standing-permission:${row.key}`} mode="info"
                        title={row.title} subtitle={row.subtitle} subtitleLines={0} showChevron={false} />)}
                </ItemGroup> : null}
            </View>
        </ListPresentationProvider>
    );
}

/**
 * Asks once, before the key changes, which standing permissions go on. Null is a Cancel and changes nothing. Something that
 * was paused and can only be set up again leaves nothing to choose.
 */
export function chooseStandingPermissions({ signal, ...input }: Omit<ChoiceProps, 'onAnswer'> & Readonly<{
    signal?: AbortSignal;
}>): Promise<readonly string[] | null> {
    if (input.permissions.every(({ confirmable, paused }) => paused && !confirmable)) return Promise.resolve([]);
    return new Promise(resolve => {
        if (signal?.aborted) return resolve(null);
        const settle = (digests: readonly string[] | null) => {
            signal?.removeEventListener('abort', abort);
            resolve(digests);
        };
        const abort = () => { Modal.hide(id); settle(null); };
        const stop = () => settle(null);
        const id = Modal.show({
            component: StandingPermissionsChoice,
            props: { ...input, onAnswer: settle },
            closeOnBackdrop: false,
            onRequestClose: stop,
            onHostUnmount: stop,
            chrome: {
                kind: 'card', title: t('standingPermissions.chooseTitle'), subtitle: t('standingPermissions.chooseBody'),
                testID: 'standing-permissions-card', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'md' },
            },
        });
        signal?.addEventListener('abort', abort, { once: true });
        if (!id) settle(null);
    });
}

const styles = StyleSheet.create(theme => ({
    body: { paddingHorizontal: theme.space.s16 },
}));
