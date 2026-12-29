import { z } from 'zod/mini';
import { PetDeviceOverrideV1Schema } from '@happier-dev/protocol/pets/selection';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { VOICE_DEFAULT_ACCESS_CHOICES, VOICE_SUMMON_SHARE_CHOICES } from '@happier-dev/protocol/voice/settings/voiceSettings';

import {
    AttentionDeviceOverridesV1Schema,
    DEFAULT_ATTENTION_DEVICE_OVERRIDES_V1,
    readAttentionDeviceLocalNotificationsEnabled,
    type AttentionDeviceOverridesV1,
} from '../../attentionDeviceOverridesV1';
import {
    PET_COMPANION_SIZE_SCALE_DEFAULT,
    normalizePetCompanionSizeScale,
} from '@/sync/domains/pets/companionSizeScale';

export const PetEnabledOverrideSchema = z.enum(['inherit', 'enabled', 'disabled']);
const PetSelectedOverrideSchema = createStoredReadSchema(PetDeviceOverrideV1Schema);
export const DesktopPetOverlayAnchorSchema = z.enum(['bottomRight', 'bottomLeft', 'topRight', 'topLeft']);
const PetCompanionSizeScaleSchema = z.catch(z.number(), PET_COMPANION_SIZE_SCALE_DEFAULT);

function serializePetCompanionSizeScaleBucket(value: number): 'small' | 'default' | 'large' | 'xlarge' {
    const scale = normalizePetCompanionSizeScale(value);
    if (scale < 0.95) return 'small';
    if (scale <= 1.05) return 'default';
    if (scale <= 1.25) return 'large';
    return 'xlarge';
}

export const ACTIVITY_SURFACE_LOCAL_SETTING_DEFINITIONS = {
    desktopNotchConversationPresentation: {
        schema: z.catch(z.enum(['overlay', 'window']), 'overlay'),
        default: 'overlay',
        description: 'Open notch conversations in the notch or a Happier window on this device',
        storageScope: 'local',
    },
    desktopWindowBotRailEnabled: {
        schema: z.catch(z.boolean(), true),
        default: true,
        description: 'Show the Bot rail in app windows on this device',
        storageScope: 'local',
    },
    activitySurfacesEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Enable activity surfaces on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Enable Live Activities on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesStrategy: {
        schema: z.enum(['dynamic_primary', 'pinned_primary', 'session_specific']),
        default: 'dynamic_primary',
        description: 'Live Activity slot strategy on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    iosLiveActivitiesEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Deprecated: legacy iOS Live Activities toggle',
        storageScope: 'local',
    },
    widgetsEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Enable widgets on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    widgetsPresetMode: {
        schema: z.enum(['summary', 'attention', 'running']),
        default: 'summary',
        description: 'Widget presentation mode on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    widgetsShowPreviewText: {
        schema: z.boolean(),
        default: true,
        description: 'Show preview text in home screen widgets',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    widgetsShowMachinePath: {
        schema: z.boolean(),
        default: true,
        description: 'Show machine and path in home screen widgets',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    iosWidgetsEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Deprecated: legacy iOS widget toggle',
        storageScope: 'local',
    },
    liveActivitiesMode: {
        schema: z.enum(['focused', 'attention', 'running']),
        default: 'focused',
        description: 'Default iOS Live Activities presentation mode',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesMaxConcurrent: {
        schema: z.union([z.literal(1), z.literal(2), z.literal(4)]),
        default: 1,
        description: 'Maximum concurrent iOS Live Activities',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesShowPreviewText: {
        schema: z.boolean(),
        default: true,
        description: 'Show preview text in iOS Live Activities',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesAllowActionButtons: {
        schema: z.boolean(),
        default: true,
        description: 'Allow action buttons in iOS Live Activities',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesIncludeReady: {
        schema: z.boolean(),
        default: true,
        description: 'Include ready sessions in iOS Live Activities',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    liveActivitiesIncludeThinking: {
        schema: z.boolean(),
        default: true,
        description: 'Include thinking sessions in iOS Live Activities',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    homeScreenWidgetsMode: {
        schema: z.enum(['summary', 'attention', 'running']),
        default: 'summary',
        description: 'Deprecated: legacy iOS home screen widget presentation mode',
        storageScope: 'local',
    },
    homeScreenWidgetsShowPreviewText: {
        schema: z.boolean(),
        default: true,
        description: 'Deprecated: legacy iOS widget preview toggle',
        storageScope: 'local',
    },
    homeScreenWidgetsShowMachinePath: {
        schema: z.boolean(),
        default: true,
        description: 'Deprecated: legacy iOS widget machine/path toggle',
        storageScope: 'local',
    },
    activitySurfaceTapTarget: {
        schema: z.enum(['open_session', 'open_sessions']),
        default: 'open_session',
        description: 'Tap target for activity surfaces on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    activitySurfacePrivacyMode: {
        schema: z.enum(['status_only', 'title_only', 'include_preview']),
        default: 'title_only',
        description: 'Privacy level for activity surface previews on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    // Null leaves the responsive device-class default to the presentation owner.
    voicePresenceContainer: {
        schema: z.catch(z.nullable(z.enum(['top_bar', 'island', 'orb'])), null),
        default: null,
        description: 'Live Voice container on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    voiceHoldToTalkEnabled: {
        schema: z.catch(z.boolean(), false),
        default: false,
        description: 'Opt into one-turn hold-to-talk on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    // Null until this device chooses; the Account's earlier choice is its first value.
    voiceSummonShare: {
        schema: z.catch(z.nullable(z.enum(VOICE_SUMMON_SHARE_CHOICES)), null),
        default: null,
        description: 'What a Voice summon offers to share from this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    voiceDefaultAccess: {
        schema: z.catch(z.nullable(z.enum(VOICE_DEFAULT_ACCESS_CHOICES)), null),
        default: null,
        description: 'Whether Voice sharing starts as see or use on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    voicePointOnScreenEnabled: {
        schema: z.catch(z.boolean(), false),
        default: false,
        description: 'Show Voice marks on the shared window itself on this Mac',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    petsEnabledOverride: {
        schema: PetEnabledOverrideSchema,
        default: 'inherit',
        description: 'Device override for pet companion enablement',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    petsSelectedPetOverride: {
        schema: PetSelectedOverrideSchema,
        default: { kind: 'inherit' },
        description: 'Device-only pet package override',
        storageScope: 'local',
    },
    petsCompanionSizeScale: {
        schema: PetCompanionSizeScaleSchema,
        default: PET_COMPANION_SIZE_SCALE_DEFAULT,
        description: 'Local companion size scale for pet surfaces on this device',
        storageScope: 'local',
        analytics: {
            trackCurrentState: true,
            trackChanges: true,
            valueKind: 'bucket',
            privacy: 'bucketed',
            identityScope: 'device_user',
            serializeCurrent: serializePetCompanionSizeScaleBucket,
        },
    },
    petsDetectCodexPets: {
        schema: z.boolean(),
        default: true,
        description: 'Discover Codex pet packages from local Codex homes on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopPetOverlayEnabledOverride: {
        schema: PetEnabledOverrideSchema,
        default: 'inherit',
        description: 'Device override for desktop pet overlay enablement',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopPetOverlayAnchor: {
        schema: DesktopPetOverlayAnchorSchema,
        default: 'bottomRight',
        description: 'Desktop pet overlay anchor on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopPetOverlayLocked: {
        schema: z.boolean(),
        default: false,
        description: 'Lock desktop pet overlay dragging on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopOverlayEnabled: {
        schema: z.boolean(),
        default: false,
        description: 'Enable the local desktop overlay on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopOverlayVisibilityMode: {
        schema: z.enum(['attention_only', 'active_sessions', 'always_when_enabled']),
        default: 'attention_only',
        description: 'Desktop overlay visibility mode on this device',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopOverlayAlwaysOnTop: {
        schema: z.boolean(),
        default: true,
        description: 'Keep the desktop overlay above other windows',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'boolean', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopOverlayDock: {
        schema: z.enum(['top', 'left', 'right', 'floating']),
        default: 'top',
        description: 'The screen edge the desktop notch docks to, or floating anywhere on the display',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    desktopOverlayDisplayMode: {
        schema: z.string(),
        default: 'automatic',
        description: 'Desktop notch display: automatic, built_in, main, or named:<storageKey>',
        storageScope: 'local',
        analytics: { trackCurrentState: false, trackChanges: false, valueKind: 'enum', privacy: 'forbidden', identityScope: 'device_user' },
    },
    desktopOverlayIdle: {
        schema: z.enum(['tip', 'full', 'hidden']),
        default: 'tip',
        description: 'What the desktop notch shows when nothing needs you',
        storageScope: 'local',
        analytics: { trackCurrentState: true, trackChanges: true, valueKind: 'enum', privacy: 'safe', identityScope: 'device_user' },
    },
    attentionDeviceOverridesV1: {
        schema: AttentionDeviceOverridesV1Schema,
        default: DEFAULT_ATTENTION_DEVICE_OVERRIDES_V1,
        description: 'Canonical local device overrides for attention delivery and activity surfaces',
        storageScope: 'local',
        analytics: {
            trackCurrentState: true,
            trackChanges: true,
            valueKind: 'enum',
            privacy: 'safe',
            identityScope: 'device_user',
            serializeCurrentProperties: (value: AttentionDeviceOverridesV1) => ({
                enabled: value.enabled,
                localNotificationsEnabled: readAttentionDeviceLocalNotificationsEnabled(value),
                foregroundBehavior: value.foregroundBehavior,
                badgeEnabled: value.badge.enabled,
                quietHoursMode: value.quietHoursOverride.mode,
                desktopHoverExpandDelay: value.desktopOverlay.hoverExpandDelay,
                liveActivityRemoteModeOverride: value.liveActivities.remoteUpdateModeOverride,
                terminalSmartSuppressionEnabled: value.terminalSmartSuppression.enabled,
            }),
        },
    },
} as const;
