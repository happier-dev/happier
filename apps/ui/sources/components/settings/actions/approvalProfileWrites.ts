import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionPolicySetInput } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import type { ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ApprovalProfileActionRowV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { ApprovalProfileArtifactChangeResultV1Schema, toApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { Modal } from '@/modal';
import { t } from '@/text';

import { addReadOnlyActions, buildSelectedActionsProfile } from './profile/addApprovalProfileActions';

/** The Account policy writer (`actions.policy.set`): profile edits are ordinary policy intents. */
export type ApprovalProfileWriter = (input: ActionPolicySetInput) => Promise<ActionExecuteResult>;

/** What a new profile starts with. Everything in it can be changed on its page. */
export type ApprovalProfileStart =
    /** Nothing: only what the person adds can run. */
    | Readonly<{ kind: 'selected' }>
    /** The Account's settings, changed by the exceptions the person adds. */
    | Readonly<{ kind: 'account' }>
    /** Today's read Actions, with the Account's answers for them. */
    | Readonly<{ kind: 'readOnly' }>
    | Readonly<{ kind: 'copy'; source: ApprovalProfileV1 }>
    /** Actions already picked somewhere else, such as for one key. */
    | Readonly<{ kind: 'selection' } & ApprovalProfileSelectedActions>;

export type ApprovalProfileSelectedActions = Readonly<{
    ids: readonly string[];
    askFirst: readonly string[];
    /** Some came from a whole group, which a profile can't hold: later Actions of that group won't join. */
    wholeGroups: boolean;
    /** Rows stored with the selection (Off, surfaces turned off, Ask first elsewhere): the profile keeps them. */
    rows?: Readonly<Record<string, ApprovalProfileActionRowV1>>;
}>;

type ApprovalProfileContent = ReturnType<typeof toApprovalProfileContentV1>;

export function buildNewApprovalProfileContent(params: Readonly<{ name: string; start: ApprovalProfileStart; account: ActionsSettingsV1 }>): ApprovalProfileContent {
    const { name, start } = params;
    if (start.kind === 'copy') return { ...toApprovalProfileContentV1(start.source), name };
    if (start.kind === 'account') return { name };
    if (start.kind === 'selection') return toApprovalProfileContentV1(buildSelectedActionsProfile(name, params.account, start));
    if (start.kind === 'selected') return { name, unlistedDefault: 'off' };
    return toApprovalProfileContentV1(addReadOnlyActions({ id: '', name, unlistedDefault: 'off' }, params.account));
}

/** Save a new profile and return it as the saved row, with the revision a key binds; a refused save has already said why. */
export async function createApprovalProfile(write: ApprovalProfileWriter, profile: ApprovalProfileContent): Promise<ReadableApprovalProfileV1 | null> {
    const created = await saveNewApprovalProfile(write, profile);
    return created ? { ...created, access: 'owner' } : null;
}

export async function saveNewApprovalProfile(write: ApprovalProfileWriter, profile: ApprovalProfileContent, owner?: ArtifactTeamOwner) {
    const result = await write({ profileChange: { kind: 'create', profile, ...(owner ? { owner } : {}) } });
    if (!result.ok) return null;
    const receipt = ApprovalProfileArtifactChangeResultV1Schema.safeParse(
        result.result && typeof result.result === 'object' && 'profileChange' in result.result
            ? result.result.profileChange : undefined,
    );
    if (!receipt.success || receipt.data.kind !== 'create') {
        Modal.alert(t('workflows.triggers.guided.profile.saveFailed'), t('common.requestFailed'));
        return null;
    }
    const { id, revision } = receipt.data;
    return { id, profile: { ...profile, id }, revision };
}

export async function renameApprovalProfile(write: ApprovalProfileWriter, row: ReadableApprovalProfileV1): Promise<void> {
    const profile = row.profile;
    const name = (await Modal.prompt(t('workflows.triggers.guided.profile.renameTitle'), undefined, {
        defaultValue: profile.name, confirmText: t('common.save'),
    }))?.trim();
    if (!name || name === profile.name) return;
    await write({ profileChange: { kind: 'update', id: row.id, expectedRevision: row.revision,
        profile: { ...toApprovalProfileContentV1(profile), name } } });
}

/** The stored Session reference becomes missing, so its approvals follow the Account settings. */
export async function confirmDeleteApprovalProfile(write: ApprovalProfileWriter, row: ReadableApprovalProfileV1): Promise<boolean> {
    const confirmed = await Modal.confirm(t('workflows.triggers.guided.profile.deleteTitle'),
        t('workflows.triggers.guided.profile.deleteMessage'),
        { confirmText: t('common.delete'), destructive: true });
    if (!confirmed) return false;
    return (await write({ profileChange: { kind: 'delete', id: row.id, expectedRevision: row.revision } })).ok;
}

/** My Sessions on this Machine use this profile by default (null: the Account settings). */
export async function setApprovalProfileMachineDefault(write: ApprovalProfileWriter, machineId: string,
    profileId: string | null): Promise<boolean> {
    return (await write({ profileChange: { kind: 'machine_default', machineId, id: profileId } })).ok;
}
