import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { APPROVAL_INVOLVEMENT_OPTIONS, approvalInvolvementHint, approvalInvolvementTitle } from '@/components/settings/levels/approvalInvolvementWords';
import { t } from '@/text';

import { PermissionModePicker } from './PermissionModePicker';
import type { PermissionModePickerStyles } from './permissionModePickerStyles';

/** How much the Agent asks here, as the start's or the Session's own owner reads it. The composer only shows and passes it on. */
export type ApprovalInvolvementControl = Readonly<{
    value: ApprovalInvolvementV1 | 'own_rules';
    /** Where an inherited level comes from, on its row. */
    attribution?: string | null;
    /** What else to know: which rules count instead. */
    notes?: readonly string[];
    /** Why no level can be chosen here. The level that counts stays readable. */
    refusal?: string | null;
    onChange: (level: ApprovalInvolvementV1) => void;
}>;

/** With the Agent's own permission mode (under it, or beside it where the window is wide and the composer stands in its middle): how much agents ask before Happier's own Actions. */
export function ApprovalInvolvementSection(props: Readonly<{
    control: ApprovalInvolvementControl;
    onSelect: (level: ApprovalInvolvementV1) => void;
    styles: PermissionModePickerStyles;
    beside?: boolean;
}>) {
    const { control } = props;
    const { theme } = useUnistyles();
    // The line between the two lists keeps clear of the panel's edges.
    const line = { borderColor: theme.colors.border.default, ...(props.beside
        ? { flex: 1, borderLeftWidth: StyleSheet.hairlineWidth, marginVertical: theme.space.s6 }
        : { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: theme.space.s6 }) };
    // The rows keep their own places beside or under the other list.
    const rows = props.beside ? { marginVertical: -theme.space.s6 } : { marginHorizontal: -theme.space.s6 };
    const ownRules = control.value === 'own_rules';
    return <View style={line}><View style={rows}><PermissionModePicker<ApprovalInvolvementV1>
        title={t('leveledSettings.involvement.title')}
        testIDPrefix="approval-involvement-"
        options={APPROVAL_INVOLVEMENT_OPTIONS.map(({ value }) => ({
            value, label: approvalInvolvementTitle(value), description: approvalInvolvementHint(value), attribution: control.attribution,
        }))}
        selected={control.value === 'own_rules' ? null : control.value}
        effectivePermissionLabel={ownRules ? approvalInvolvementTitle('own_rules') : undefined}
        notes={[...(control.refusal ? [control.refusal] : []), ...control.notes ?? []]}
        disabled={Boolean(control.refusal)}
        onSelect={props.onSelect}
        styles={props.styles}
    /></View></View>;
}
