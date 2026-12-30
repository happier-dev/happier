import {
    LaunchProfilePlacementPreferenceV1ProtocolSchema,
    LaunchProfileCheckoutPreferenceV1ProtocolSchema,
    resolveLaunchProfilePlacementDirectoryIntentV1,
    SESSION_PRESET_BODY_VERSION,
} from '@happier-dev/protocol/profiles/v2/schema';
export { readSessionStartCheckoutChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import type { PluginActionInputById } from '../actions/actionTypeMap.generated.js';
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
