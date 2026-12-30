import * as React from 'react';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { StyleSheet } from 'react-native-unistyles';

/** The heading over a profile's own rules, or what an empty profile does and how to start it. */
export const ApprovalProfileRulesHeading = React.memo(function ApprovalProfileRulesHeading(props: Readonly<{
    profile: ApprovalProfileV1;
    /** `null` while a search narrows the rules below. */
    count: number | null;
    /** Offered to an empty selected-only profile; `null` while there is nothing to add or nobody who may. */
    readActionCount: number | null;
    onAdd: (() => void) | null;
    onAddReads: () => void;
}>) {
    const { onAdd, profile } = props;
    const off = profile.unlistedDefault === 'off';
    const empty = props.count === 0;
    return (
        <ItemGroup
            testID="settings-actions:approval-profile-rules"
            title={t(off ? 'approvalProfilePage.actionsTitle' : 'approvalProfilePage.exceptionsTitle')}
            titleAccessory={props.count === null ? undefined : <Text variant="meta" style={styles.count}>{String(props.count)}</Text>}
            description={t(off ? 'approvalProfilePage.actionsDescription' : 'approvalProfilePage.exceptionsDescription')}
            action={onAdd && !empty ? (
                <SectionActionButton testID="settings-actions:approval-profile-rules:add" icon="plus"
                    title={t('approvalProfilePage.addActions')} onPress={onAdd} />
            ) : undefined}
        >
            {empty ? (
                <EmptyState
                    testID="settings-actions:approval-profile-rules:empty"
                    layout="centered"
                    title={t(off ? 'approvalProfilePage.emptyTitle' : 'approvalProfilePage.emptyExceptionsTitle')}
                    subtitle={t(off ? 'approvalProfilePage.emptyBody' : 'approvalProfilePage.emptyExceptionsBody', { name: profile.name })}
                    primaryAction={onAdd ? { label: t('approvalProfilePage.addActions'), onPress: onAdd,
                        testID: 'settings-actions:approval-profile-rules:add' } : undefined}
                    secondaryAction={onAdd && off && props.readActionCount !== null ? {
                        label: t('approvalProfilePage.addReads', { count: props.readActionCount }), onPress: props.onAddReads,
                        testID: 'settings-actions:approval-profile-rules:add-reads' } : undefined}
                />
            ) : null}
        </ItemGroup>
    );
});

/** What the profile does with every Action it doesn't name, now and later. */
export const ApprovalProfileDefaultRow = React.memo(function ApprovalProfileDefaultRow(props: Readonly<{
    profile: ApprovalProfileV1;
    /** The Actions this device knows that the profile doesn't name. */
    unlistedCount: number;
    disabled: boolean;
    onChange: (unlistedDefault: 'off' | 'inherit') => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const selected = props.profile.unlistedDefault === 'off' ? 'off' : 'inherit';
    return (
        <ItemGroup>
            <DropdownMenu
                testID="settings-actions:approval-profile-default"
                open={open}
                onOpenChange={(next) => setOpen(props.disabled ? false : next)}
                selectedId={selected}
                items={[
                    { id: 'off', testID: 'settings-actions:approval-profile-default:off', title: t('approvalProfilePage.defaultOff'),
                        subtitle: t('approvalProfilePage.defaultOffDescription', { count: props.unlistedCount }) },
                    { id: 'inherit', testID: 'settings-actions:approval-profile-default:inherit', title: t('approvalProfilePage.defaultInherit'),
                        subtitle: t('approvalProfilePage.defaultInheritDescription') },
                ]}
                onSelect={(id) => {
                    setOpen(false);
                    if (id !== selected) props.onChange(id === 'off' ? 'off' : 'inherit');
                }}
                itemTrigger={{
                    title: t('approvalProfilePage.defaultTitle'),
                    subtitle: selected === 'off' ? t('approvalProfilePage.defaultOffDescription', { count: props.unlistedCount }) : t('approvalProfilePage.defaultInheritDescription'),
                    showSelectedSubtitle: false,
                    itemProps: { disabled: props.disabled },
                }}
            />
        </ItemGroup>
    );
});

const styles = StyleSheet.create((theme) => ({ count: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] } }));
