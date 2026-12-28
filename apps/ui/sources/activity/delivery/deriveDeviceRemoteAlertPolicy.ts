import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { DEFAULT_ATTENTION_DELIVERY_POLICY_V1, type AttentionDeliveryPolicyV1 } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { DeviceRemoteAlertPolicyV1Schema, readAccountRemoteAlertSettings, type DeviceRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';

import {
    AttentionDeviceOverridesV1Schema,
    type AttentionDeviceOverridesV1,
} from '@/sync/domains/settings/attentionDeviceOverridesV1';
import { localSettingsParse, type LocalSettings } from '@/sync/domains/settings/localSettings';

import { resolveEffectiveAttentionDeliveryPolicy } from './resolveActivityAttentionDeliveryPlan';
import { resolveDeviceQuietHoursOverride } from './resolveQuietHoursState';

/**
 * The platform support actually reported by this build's shipped native alert
 * consumer. A device may only claim `nativeConsumer` once that consumer exists;
 * a capability report is not itself proof that an enriched alert can be
 * rendered (Lane 09C §10.4 C5b step 5).
 */
export type DeviceRemoteAlertNativeSupport = Readonly<{ platform: 'ios' | 'android' }>;

/** One mapping from reported platform support to the registered consumer id. */
export function resolveDeviceRemoteAlertNativeConsumer(
    support: DeviceRemoteAlertNativeSupport,
): DeviceRemoteAlertPolicyV1['nativeConsumer'] {
    return support.platform === 'ios' ? 'ios_service_extension_v1' : 'android_native_v1';
}

function projectQuietHoursOverride(
    overrides: AttentionDeviceOverridesV1,
): DeviceRemoteAlertPolicyV1['quietHoursOverride'] {
    const override = resolveDeviceQuietHoursOverride(overrides);
    if (override.mode !== 'custom') return { mode: override.mode };
    return {
        mode: 'custom',
        timezone: override.timezone,
        windows: override.windows.map(({ startLocalTime, endLocalTime, days }) => ({
            startLocalTime,
            endLocalTime,
            ...(days ? { days: [...days] } : {}),
        })),
    };
}

export function readDeviceRemotePreviewCeiling(localSettings: unknown): DeviceRemoteAlertPolicyV1['previewCeiling'] {
    const local = localSettingsParse(localSettings ?? {});
    const overrides = AttentionDeviceOverridesV1Schema.parse(local.attentionDeviceOverridesV1);
    return previewCeiling(overrides);
}

function previewCeiling(overrides: AttentionDeviceOverridesV1): DeviceRemoteAlertPolicyV1['previewCeiling'] {
    return overrides.enabled === false ? 'account' : overrides.privacy.previewBehavior;
}

type DeviceRemoteAlertPreferences = Pick<DeviceRemoteAlertPolicyV1,
    'enabled' | 'quietHoursOverride' | 'foregroundBehavior' | 'previewCeiling'> & { soundVolume: number | null; badgeOptOut: boolean };

/** The device preferences that can change remote policy or its prepared native preview. */
export function readDeviceRemoteAlertPreferences(
    local: Pick<LocalSettings, 'deviceRemoteAlertsEnabled' | 'attentionDeviceOverridesV1'>,
): DeviceRemoteAlertPreferences {
    const overrides = local.attentionDeviceOverridesV1;
    const inherits = !overrides.enabled;
    return {
        enabled: local.deviceRemoteAlertsEnabled === true,
        quietHoursOverride: inherits ? { mode: 'account' } : projectQuietHoursOverride(overrides),
        foregroundBehavior: inherits ? 'account' : overrides.foregroundBehavior,
        previewCeiling: previewCeiling(overrides),
        soundVolume: inherits ? null : overrides.sounds.volume,
        badgeOptOut: !inherits && !(overrides.badge.enabled && overrides.badge.includeUnread
            && overrides.badge.includePendingPermissionRequests && overrides.badge.includePendingUserActionRequests),
    };
}

/** The Home counts unread work, permission requests and questions, so its count fits only a badge that shows all three. */
function showsWholeHomeBadgeCount({ channels: { badge }, events }: AttentionDeliveryPolicyV1): boolean {
    return badge.enabled !== false && (['ready', 'permission_request', 'user_action_request'] as const)
        .every(event => events[event]?.enabled !== false && badge.events[event]?.enabled !== false);
}

/**
 * Derive the narrow device overlay this device may publish with its push-token
 * registration.
 *
 * It is not a second Account policy: it carries only the quiet-hours,
 * foreground, preview-ceiling and volume semantics the existing device-override
 * owner already expresses, plus the device opt-in and permission to include a
 * single-Home badge count. The other local delivery controls stay on this device.
 *
 * While the Account has not opted into limited policy disclosure, a device that
 * is switched off publishes that alone: a Home tells about its own checks unasked.
 *
 * `null` means this device publishes no policy at all: either it is on and the
 * Account has not opted in, or this build ships no native alert consumer that
 * could present an enriched alert.
 */
export function deriveDeviceRemoteAlertPolicyV1(params: Readonly<{
    accountSettings: Partial<AccountSettings> | Readonly<Record<string, unknown>> | null | undefined;
    localSettings: Partial<LocalSettings> | Readonly<Record<string, unknown>> | null | undefined;
    nativeSupport: DeviceRemoteAlertNativeSupport | null;
    countsOnlyThisHome?: boolean;
}>): DeviceRemoteAlertPolicyV1 | null {
    if (!params.nativeSupport) return null;
    const account = readAccountRemoteAlertSettings(params.accountSettings);
    const shared = account.sessionRemoteAlertsEnabled === true || account.machineOfflineAlertsV1.machineIds.length > 0;
    const localSettings = localSettingsParse(params.localSettings ?? {});
    const { badgeOptOut: _badgeOptOut, ...chosen } = readDeviceRemoteAlertPreferences(localSettings);
    if (!shared && chosen.enabled) return null;
    const device = shared ? chosen : { enabled: false, quietHoursOverride: { mode: 'account' },
        foregroundBehavior: 'account', previewCeiling: 'account', soundVolume: DEFAULT_ATTENTION_DELIVERY_POLICY_V1.sounds.volume };
    const badgeEnabled = device.enabled && account.sessionRemoteAlertsEnabled === true
        && params.countsOnlyThisHome === true
        && showsWholeHomeBadgeCount(resolveEffectiveAttentionDeliveryPolicy({ accountSettings: account, localSettings }));

    const parsed = DeviceRemoteAlertPolicyV1Schema.safeParse({
        ...device,
        ...(badgeEnabled ? { badgeEnabled: true } : {}),
        v: 1,
        nativeConsumer: resolveDeviceRemoteAlertNativeConsumer(params.nativeSupport),
        soundVolume: device.soundVolume ?? account.attentionDeliveryPolicyV1.sounds.volume,
    });
    return parsed.success ? parsed.data : null;
}

/** Structural equality so an unchanged overlay never re-writes the token row. */
export function areDeviceRemoteAlertPoliciesEqual(
    left: DeviceRemoteAlertPolicyV1 | null,
    right: DeviceRemoteAlertPolicyV1 | null,
): boolean {
    if (left === null || right === null) return left === right;
    if (left.enabled !== right.enabled) return false;
    if ((left.badgeEnabled === true) !== (right.badgeEnabled === true)) return false;
    if (left.nativeConsumer !== right.nativeConsumer) return false;
    if (left.foregroundBehavior !== right.foregroundBehavior) return false;
    if (left.previewCeiling !== right.previewCeiling) return false;
    if (left.soundVolume !== right.soundVolume) return false;
    if (left.quietHoursOverride.mode !== right.quietHoursOverride.mode) return false;
    if (left.quietHoursOverride.mode !== 'custom' || right.quietHoursOverride.mode !== 'custom') return true;
    if (left.quietHoursOverride.timezone !== right.quietHoursOverride.timezone) return false;
    if (left.quietHoursOverride.windows.length !== right.quietHoursOverride.windows.length) return false;
    return left.quietHoursOverride.windows.every((window, index) => {
        const other = right.quietHoursOverride.mode === 'custom' ? right.quietHoursOverride.windows[index] : undefined;
        return Boolean(other)
            && window.startLocalTime === other!.startLocalTime
            && window.endLocalTime === other!.endLocalTime
            && (window.days ?? []).join(',') === (other!.days ?? []).join(',');
    });
}
