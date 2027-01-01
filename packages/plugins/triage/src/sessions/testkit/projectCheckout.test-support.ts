import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SettingsDeclarationActionInputSchemasV1, SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { loadManagedSessionDefaultsContextV1, ProjectSessionDefaultsGetInputV1Schema, ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';

export const checkoutProject = { serverId: 'server-a', projectKey: 'matched-project' } as const;

export async function readTestCheckoutDefaults(input: unknown, saved: Readonly<{
    project?: 'own_worktree' | 'same_folder';
    account?: 'git_worktree' | 'current_path';
    refused?: boolean;
    unavailable?: boolean;
}> = {}, project: Readonly<{ serverId: string; projectKey: string }> = checkoutProject) {
    const selection = ProjectSessionDefaultsGetInputV1Schema.parse(input);
    if (selection.projectRef?.projectKey !== project.projectKey
        || selection.projectRef.serverId !== project.serverId) throw new Error('Wrong Project defaults');
    const output = await loadManagedSessionDefaultsContextV1(selection, {
        readPersonalDefaults: async () => {
            if (saved.unavailable) throw new Error('Project defaults unavailable');
            return saved.project === undefined ? null : { revision: 1, defaults: { preferredLocalCheckout: saved.project } };
        },
        readSource: async () => ({ ok: false as const, error: 'unexpected_source_read' }),
    });
    return ProjectSessionDefaultsGetOutputV1Schema.parse(output);
}

export function readTestCheckoutSetting(input: unknown, saved: Parameters<typeof readTestCheckoutDefaults>[1] = {}) {
    const { anchor } = SettingsDeclarationActionInputSchemasV1['settings.get'].parse(input);
    if (anchor !== 'session.defaultWorktree') throw new Error('Wrong Account setting');
    if (saved.refused) return ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'permission_denied', error: 'Account settings refused' });
    return SettingsDeclarationActionOutputSchemasV1['settings.get'].parse(
        saved.account === undefined ? { anchor, unset: true } : { anchor, value: saved.account },
    );
}
