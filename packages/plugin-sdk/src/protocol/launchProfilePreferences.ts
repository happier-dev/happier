import {
    LaunchProfilePlacementPreferenceV1ProtocolSchema,
    LaunchProfileCheckoutPreferenceV1ProtocolSchema,
    resolveLaunchProfilePlacementDirectoryIntentV1,
    SESSION_PRESET_BODY_VERSION,
} from '@happier-dev/protocol/profiles/v2/schema';
import { ACCOUNT_SETTING_DEFINITIONS, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
export { SETTINGS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
export { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
export { readAccountLocalCheckoutChoiceV1, readProjectLocalCheckoutChoiceV1, readSessionStartCheckoutChoiceV1, UNATTENDED_FIX_DEFAULT_CHECKOUT_V1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import type { PluginActionInputById, PluginActionResultById } from '../actions/actionTypeMap.generated.js';
import type { ProtocolComposableSchema } from './protocolFacade.js';

type Profile = PluginActionInputById['launch_profiles.create']['profile'];
export type LaunchProfilePlacementPreferenceV1 = NonNullable<Profile['placement']>;
export type LaunchProfileCheckoutPreferenceV1 = NonNullable<Profile['checkout']>;
export type SessionDirectoryIntentV1 = NonNullable<ReturnType<typeof resolveLaunchProfilePlacementDirectoryIntentV1>>;
export { resolveLaunchProfilePlacementDirectoryIntentV1, SESSION_PRESET_BODY_VERSION };

/** Neutral projections of the Profile owner's preference grammar. */
export const ProtocolLaunchProfilePlacementPreferenceV1Schema: ProtocolComposableSchema<NonNullable<Profile['placement']>> =
    LaunchProfilePlacementPreferenceV1ProtocolSchema;
export const ProtocolLaunchProfileCheckoutPreferenceV1Schema: ProtocolComposableSchema<NonNullable<Profile['checkout']>> =
    LaunchProfileCheckoutPreferenceV1ProtocolSchema;

type ActionReplyReader<T> = Readonly<{
    safeParse(value: unknown): Readonly<{ success: true; data: T } | { success: false }>;
}>;

export const ProtocolProjectSessionDefaultsGetOutputV1Schema: ActionReplyReader<PluginActionResultById['projects.sessionDefaults.get']> =
    ProjectSessionDefaultsGetOutputV1Schema;
export const ProtocolSettingsGetOutputV1Schema: ActionReplyReader<PluginActionResultById['settings.get']> =
    SettingsDeclarationActionOutputSchemasV1['settings.get'];
export const ProtocolSessionDefaultWorktreeValueV1Schema: ActionReplyReader<AccountSettings['newSessionDefaultCheckoutModeV1']> =
    ACCOUNT_SETTING_DEFINITIONS.newSessionDefaultCheckoutModeV1.mutationSchema;
