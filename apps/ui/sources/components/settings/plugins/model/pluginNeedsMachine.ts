import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';

/**
 * Whether a plugin can do nothing for a person until they have a computer: it declares work one of their Machines
 * takes on, or none of its Actions runs from the Account alone. A request prepared for another computer and a helper
 * only the plugin's own page may call are not things it does by itself.
 */
export function pluginNeedsMachine(declaration: PluginPortableReleaseManifestV1): boolean {
    const { actions, machineRoles } = declaration.contributes;
    return machineRoles.length > 0 || !actions.some(action => action.execution.target === 'account'
        && !action.execution.requestDataFor && !action.personOnly);
}
