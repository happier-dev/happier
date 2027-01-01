import * as React from 'react';
import { APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1, readApprovalInvolvementChoiceV1, readSessionApprovalInvolvementV1, type ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { resolveSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { resolveManagedSessionDefaults, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { ApprovalInvolvementControl } from '@/components/sessions/agentInput/components/ApprovalInvolvementSection';
import { approvalInvolvementNotes } from '@/components/settings/levels/approvalInvolvementWords';
import { withoutLeveledSettingChoice } from '@/components/settings/levels/offeredLeveledSettings';
import { describeInheritedDefaultSource, type InheritedDefaultSourceNames } from '@/components/settings/teams/defaults/inheritedDefaultSourceLabel';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { t } from '@/text';

/**
 * How much agents ask in the Session being started. The start's own resolver decides its profile, and the reader of a
 * running Session says what that profile and the mode shown here come to, so both say the same.
 */
export function useNewSessionApprovalInvolvement(params: Readonly<{
    start: ReturnType<typeof resolveSessionStartV1> | null;
    startSettings: LeveledSettingChoicesV1 | undefined;
    setStartSettings: (settings: LeveledSettingChoicesV1) => void;
    changeApprovalProfile: (value: string | null | undefined) => void;
    /** The approval profile the chosen Preset or Crew lead brings. */
    setupApprovalProfileId?: string | null;
    defaultsContext: ManagedSessionDefaultsContext;
    agentTargetKey: string;
    setupNames: Readonly<{ preset?: string; crew?: string }>;
    sourceNames: InheritedDefaultSourceNames;
    /** The mode this start submits, and whether somebody picked it here. */
    permissionMode: PermissionMode;
    permissionModeExplicit: boolean;
    changePermissionMode: (mode: PermissionMode) => void;
    startsInCloud: boolean;
    /** False where the page that embeds this start decides it. */
    offered: boolean;
}>): Readonly<{
    value: ApprovalInvolvementControl['value'];
    source: SourceOfLevel;
    control: ApprovalInvolvementControl | undefined;
    /** Takes the level chosen for this start back; the mode follows the one that counts then. */
    resetLevel: (next: ApprovalInvolvementV1 | undefined) => void;
}> {
    const { agentTargetKey, defaultsContext, offered, permissionMode, setupNames, sourceNames, start, startsInCloud, startSettings } = params;
    const managed = start?.ok ? start.managed : null;
    const value = start?.ok ? readSessionApprovalInvolvementV1({
        approvalProfileId: start.fields.approvalProfileId, permissionMode,
        approvalProfileTeamOrGroupDerived: start.managed.approvalProfileId.teamOrGroupDerived,
    }) : readApprovalInvolvementChoiceV1(startSettings) ?? 'imp';
    const source = value === managed?.approvalInvolvement.value ? managed.approvalInvolvement.source : undefined;

    // A mode picked by hand before would outvote the level chosen now, as it would in a running Session.
    const followLevel = (level: ApprovalInvolvementV1) => {
        const mode = APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1[level];
        if (params.permissionModeExplicit && mode !== permissionMode) params.changePermissionMode(mode);
    };
    const onChange = useEventCallback<ApprovalInvolvementControl['onChange']>((level) => {
        params.setStartSettings({ ...startSettings, approvalInvolvement: level });
        // Ask me brings its own approval profile; the others use none. A Team's stays and still counts.
        const inherited = resolveManagedSessionDefaults({ ...defaultsContext, agentTargetKey }).approvalProfileId;
        const replaces = level !== 'ask' && !inherited.teamOrGroupDerived && (params.setupApprovalProfileId ?? inherited.value) != null;
        params.changeApprovalProfile(replaces ? null : undefined);
        followLevel(level);
    });
    const resetLevel = useEventCallback((next: ApprovalInvolvementV1 | undefined) => {
        params.setStartSettings(withoutLeveledSettingChoice(startSettings, 'approvalInvolvement') ?? {});
        params.changeApprovalProfile(undefined);
        if (next) followLevel(next);
    });

    const attribution = source === 'preset' ? setupNames.preset ?? t('leveledSettings.place.preset')
        : source === 'crew-row' ? setupNames.crew ?? t('leveledSettings.place.crew')
            : describeInheritedDefaultSource(source, sourceNames);
    const refusal = startsInCloud ? t('leveledSettings.start.cloud') : null;
    const control = React.useMemo((): ApprovalInvolvementControl | undefined => offered ? {
        value, attribution, refusal, onChange,
        notes: approvalInvolvementNotes(value),
    } : undefined, [attribution, offered, onChange, refusal, value]);
    return { value, source, control, resetLevel };
}

export type SourceOfLevel = ReturnType<typeof resolveManagedSessionDefaults>['approvalInvolvement']['source'] | undefined;
