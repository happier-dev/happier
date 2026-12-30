import * as React from 'react';
import { isActionAllowedByProfileDefaultV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import { approvalProfileCredentialRulesEqualV1, toApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { resolveApprovalProfileActionDefaultV1, resolveProfiledActionsSettingsV1, type ApprovalProfileV1,
    type ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ActionSettingsActionId, ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { ApiTokenSettingsScope, useApiTokenSettingsScopeController, useOptionalApiTokenSettingsScopeController } from '@/components/settings/apiTokens/collection/ApiTokenSettingsScope';
import { useApiTokenSettingsControllerState } from '@/components/settings/apiTokens/useApiTokenSettingsControllerState';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useSetting } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { listApprovalProfileConnections } from '@/sync/engine/settings/approvalProfileConnections';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { ApprovalProfileWriter } from '../approvalProfileWrites';
import { buildActionSettingsEntry, type ActionSettingsContributedAction } from '../buildActionSettingsEntries';
import { useActionSettingsAvailability } from '../useActionSettingsAvailability';
import { nameApprovalProfileParts } from './describeApprovalProfile';
import { resolveApprovalProfileActionChoice } from './approvalProfileActionChoice';
import { beginApprovalProfileDraftSave, discardApprovalProfileDraft, finishApprovalProfileDraftSave, haveSameApprovalProfileRules, listApprovalProfileDraftChanges, pickApprovalProfileDraftRules, useApprovalProfileDraft,
    type ApprovalProfileDraft } from './approvalProfileDrafts';

const RANK = { off: 0, ask_first: 1, allowed: 2 } as const;

/**
 * A profile's unsaved edits, on its page and on each Action's page in it: what changes, Cancel and Save. Save writes the
 * whole draft once, at the revision it was made from; if someone saved other rules meanwhile, it stops instead of
 * overwriting them.
 */
export const ApprovalProfileDraftBar = React.memo(function ApprovalProfileDraftBar(props: Readonly<{
    profileRow: ReadableApprovalProfileV1;
    account: ActionsSettingsV1;
    contributedActions: readonly ActionSettingsContributedAction[];
    write: ApprovalProfileWriter;
}>) {
    const scope = useStorage((state) => state.settingsScope, { settingsScope: true });
    const draft = useApprovalProfileDraft(scope, props.profileRow.id);
    const settled = draft !== null && !draft.saving && haveSameApprovalProfileRules(draft.profile, props.profileRow.profile);
    // The saved profile already says this (saved here, or the same change made elsewhere): nothing is left to save.
    React.useEffect(() => {
        if (settled && scope) discardApprovalProfileDraft(scope, props.profileRow.id, draft);
    }, [draft, props.profileRow.id, scope, settled]);
    const hasScope = useOptionalApiTokenSettingsScopeController() !== null;
    const affectsCredentials = React.useMemo(() => draft !== null && !approvalProfileCredentialRulesEqualV1(
        toApprovalProfileContentV1(draft.base), toApprovalProfileContentV1(draft.profile)), [draft]);
    if (!draft || settled || !scope) return null;
    const notice = { ...props, draft,
        discard: () => discardApprovalProfileDraft(scope, props.profileRow.id, draft),
        beginSave: () => beginApprovalProfileDraftSave(scope, draft),
        finishSave: (saved: boolean) => finishApprovalProfileDraftSave(scope, draft, saved),
    };
    // Only a change to an owned profile's credential rules can affect its connections.
    if (props.profileRow.access !== 'owner' || !affectsCredentials) return <DraftNotice {...notice} reach={NO_REACH} />;
    // An Action's page acquires the key list when the draft can affect credentials.
    return hasScope ? <ConnectedDraftNotice {...notice} /> : <ApiTokenSettingsScope><ConnectedDraftNotice {...notice} /></ApiTokenSettingsScope>;
});

/** What saving does beyond the profile: the keys that get the new rules, and the embed keys made from them, which stop. */
type DraftReach = Readonly<{
    status: 'loading' | 'read' | 'unread';
    connections: number;
    /** The connections by name; empty when one of them can't be named here. */
    names: readonly string[];
    embeds: number;
    embedParents: readonly string[];
}>;
const NO_REACH: DraftReach = { status: 'read', connections: 0, names: [], embeds: 0, embedParents: [] };

function ConnectedDraftNotice(props: Omit<React.ComponentProps<typeof DraftNotice>, 'reach'>) {
    const { listError, phase, tokens } = useApiTokenSettingsControllerState(useApiTokenSettingsScopeController());
    const { profileRow } = props;
    const reach = React.useMemo<DraftReach>(() => {
        const connections = listApprovalProfileConnections(tokens, profileRow.id);
        const parents = connections.filter((token) => token.activeChildCount > 0);
        return {
            status: listError !== null || phase === 'error' ? 'unread' : phase === 'ready' ? 'read' : 'loading',
            connections: connections.length,
            names: connections.every((token) => token.label) ? connections.map((token) => token.label) : [],
            embeds: parents.reduce((total, token) => total + token.activeChildCount, 0),
            embedParents: parents.map((token) => token.label),
        };
    }, [listError, phase, profileRow.id, tokens]);
    return <DraftNotice {...props} reach={reach} />;
}

function DraftNotice(props: Readonly<React.ComponentProps<typeof ApprovalProfileDraftBar> & {
    draft: ApprovalProfileDraft;
    discard: () => void;
    beginSave: () => boolean;
    finishSave: (saved: boolean) => void;
    reach: DraftReach;
}>) {
    const { draft, profileRow, reach } = props;
    const { saving } = draft;
    const availability = useActionSettingsAvailability();
    const scmRemoteConfirmPolicy = useSetting('scmRemoteConfirmPolicy');
    const changes = React.useMemo(() => listApprovalProfileDraftChanges(draft), [draft]);
    const changedElsewhere = !haveSameApprovalProfileRules(draft.base, profileRow.profile);

    const widened = () => {
        const choose = (profile: ApprovalProfileV1, settings: ActionsSettingsV1, actionId: ActionSettingsActionId) => {
            const entry = buildActionSettingsEntry({ actionId, settings, availability, contributedActions: props.contributedActions, translate: t });
            const choice = entry && resolveApprovalProfileActionChoice({ entry, settings, account: props.account, profile, scmRemoteConfirmPolicy });
            return { title: entry?.title ?? actionId, modes: new Map(choice?.surfaces.map(({ surface, mode }) => [surface, mode])) };
        };
        const settingsOf = (profile: ApprovalProfileV1) => resolveProfiledActionsSettingsV1(props.account, profile.id, {
            boundProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
        }).settings;
        const before = settingsOf(draft.base);
        const after = settingsOf(draft.profile);
        const beforeDefault = resolveApprovalProfileActionDefaultV1(draft.base);
        return [...changes.added, ...changes.changed, ...changes.reset].flatMap((id) => {
            const actionId = id as ActionSettingsActionId;
            const next = choose(draft.profile, after, actionId);
            // Not listed under an Off default, it could do nothing, whatever a plugin's own definition says.
            const couldRun = isActionAllowedByProfileDefaultV1(beforeDefault, id);
            const previous = couldRun ? choose(draft.base, before, actionId).modes : new Map();
            return [...next.modes].some(([surface, mode]) => RANK[mode] > RANK[(previous.get(surface) ?? 'off') as keyof typeof RANK])
                ? [next.title] : [];
        });
    };

    // Embed keys end with any change to the rules, narrowing included, so this is said before Save, never after.
    const stopsEmbeds = reach.status === 'unread' ? t('approvalProfilePage.stopsEmbedsUnknown')
        : reach.embeds > 0 ? t('approvalProfilePage.stopsEmbedsTitle', { names: joinList(reach.embedParents), count: reach.embeds }) : null;
    const afterEmbeds = [t('approvalProfilePage.stopsEmbedsAfter'), reach.names.length > 0
        ? t('approvalProfilePage.staysConnected', { names: nameApprovalProfileParts(reach.names), count: reach.names.length }) : null].filter(Boolean).join(' ');

    const save = useEventCallback(async () => {
        const name = profileRow.profile.name;
        const titles = widened();
        const opensDefault = changes.defaultChanged && draft.profile.unlistedDefault !== 'off';
        if (titles.length > 0 || opensDefault) {
            const names = nameApprovalProfileParts(titles);
            // The count only names the whole change while the default stays off.
            const confirmed = await Modal.confirm(opensDefault ? t('approvalProfilePage.widenTitle') : t('approvalProfilePage.widenTitleCount', { count: titles.length }), [
                titles.length > 0 ? t('approvalProfilePage.widenBody', { names, profile: name }) : null,
                opensDefault ? t('approvalProfilePage.widenDefault') : null,
                reach.names.length > 0 ? t('approvalProfilePage.widenConnectionsNamed', { names: nameApprovalProfileParts(reach.names) })
                    : reach.connections > 0 || reach.status === 'unread' ? t('approvalProfilePage.widenConnections') : null,
                stopsEmbeds,
                reach.embeds > 0 && reach.status !== 'unread' ? t('approvalProfilePage.stopsEmbedsAfter') : null,
            ].filter(Boolean).join(' '), { confirmText: t('approvalProfilePage.widenConfirm') });
            if (!confirmed) return;
        }
        if (!props.beginSave()) return;
        let saved = false;
        try {
            // Only the rules come from the draft. Keep metadata saved while it was open.
            const result = await props.write({ profileChange: { kind: 'update', id: profileRow.id, expectedRevision: profileRow.revision,
                profile: toApprovalProfileContentV1({ ...profileRow.profile, ...pickApprovalProfileDraftRules(draft.profile) }) } });
            saved = result.ok;
        } finally {
            props.finishSave(saved);
        }
    });

    // What a save ends comes first, in place of what changed (lab r4 `p-embeds`).
    const stopsNamed = reach.status !== 'unread' && reach.embeds > 0;
    const cancel = { label: t('common.cancel'), testID: 'settings-actions:approval-profile-draft:cancel', disabled: saving, onPress: props.discard };
    if (changedElsewhere && !saving) {
        return (
            <AttentionBanner
                testID="settings-actions:approval-profile-draft"
                title={t('approvalProfilePage.conflictTitle')}
                description={t('approvalProfilePage.conflictBody')}
                announce="status"
                secondaryAction={cancel}
            />
        );
    }
    return (
        <AttentionBanner
            testID="settings-actions:approval-profile-draft"
            iconName="warning-circle"
            title={stopsNamed ? stopsEmbeds! : t('approvalProfilePage.unsaved')}
            description={stopsNamed ? afterEmbeds : [[
                changes.added.length > 0 ? t('approvalProfilePage.added', { count: changes.added.length }) : null,
                changes.changed.length > 0 ? t('approvalProfilePage.changed', { count: changes.changed.length }) : null,
                changes.reset.length > 0 ? t('approvalProfilePage.reset', { count: changes.reset.length }) : null,
                changes.defaultChanged ? t('approvalProfilePage.defaultChanged') : null,
                reach.connections > 0 ? t('approvalProfilePage.affects', { count: reach.connections }) : null,
            ].filter(Boolean).join(' · '), stopsEmbeds].filter(Boolean).join('. ')}
            action={{ label: t('common.save'), testID: 'settings-actions:approval-profile-draft:save', display: 'default', loading: saving,
                // Until the keys are read, Save couldn't say what it stops.
                disabled: reach.status === 'loading',
                onPress: () => { void save(); } }}
            secondaryAction={cancel}
        />
    );
}
