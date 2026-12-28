import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_KINDS_V1,
    type HealthCheckKindV1, type PluginContributionRef } from '@happier-dev/plugin-sdk';

export function savedBuiltinHealthCheckActionId(kind: HealthCheckKindV1): `health/${HealthCheckKindV1}` {
    return `health/${kind}`;
}

export function readSavedBuiltinHealthCheckAction(kind: PluginContributionRef): PluginContributionRef | null {
    if (kind.pluginId !== HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1) return null;
    const builtin = HEALTH_CHECK_KINDS_V1.find(id => id === kind.localId);
    return builtin ? { pluginId: kind.pluginId, localId: savedBuiltinHealthCheckActionId(builtin) } : null;
}

/** The built-in machine role this plugin's background services run under: saved checks and everything they watch for. */
export const MACHINE_SERVICES_ROLE_ID = 'deployments';
/** A machine going offline or online is told by its connection, so these events need no background service. */
export const MACHINE_PRESENCE_EVENT_IDS = { offline: 'machine-offline', online: 'machine-online' } as const;

/** The role a machine needs to watch for this event by itself; null when none of this plugin's services watches for it. */
export function readMachineServicesEventRoleId(event: PluginContributionRef): string | null {
    if (event.pluginId !== HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1) return null;
    return Object.values(MACHINE_PRESENCE_EVENT_IDS).some(id => id === event.localId) ? null : MACHINE_SERVICES_ROLE_ID;
}

export const HEALTH_CHECK_NOW_ACTION_ID = 'saved-check/run';
export const HEALTH_CHECK_NOW_ACTION_REF = { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: HEALTH_CHECK_NOW_ACTION_ID } as const;

export const HEALTH_REMOVE_ACTION_ID = 'health/remove';
export const HEALTH_REMOVE_ACTION_REF = { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: HEALTH_REMOVE_ACTION_ID } as const;

/** Retained Account reads, distinct from Actions that execute a fresh health probe. */
export const HEALTH_RESULTS_ACTION_ID = 'health/results';
export const HEALTH_RESULTS_ACTION_REF = { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: HEALTH_RESULTS_ACTION_ID } as const;
