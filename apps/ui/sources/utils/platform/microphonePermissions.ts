import { Platform, Linking } from 'react-native';
import { Modal } from '@/modal';
import { t } from '@/text';
import { desktopHostKind, desktopHostPlatform, invokeDesktopHost, isDesktopHost } from '@/utils/platform/desktopHost';
import { fireAndForget } from '@/utils/system/fireAndForget';

async function loadExpoAudioModule() {
  const { AudioModule } = await import('expo-audio');
  return AudioModule;
}

export interface MicrophonePermissionResult {
  granted: boolean;
  canAskAgain?: boolean;
  /** No microphone is connected: nothing was denied, and asking again cannot help until one is. */
  unavailable?: boolean;
  /** Explicit state from a non-prompting permission check, even if a phone can ask again. */
  denied?: boolean;
  /** Capture failed before a permission decision, for example when the input was busy. */
  captureFailure?: { cause: unknown };
}

/** The setup-facing reading of one permission result. */
export type MicrophonePermissionState = 'granted' | 'denied' | 'unavailable' | 'unknown';

export function readMicrophonePermissionState(result: MicrophonePermissionResult): MicrophonePermissionState {
  if (result.granted) return 'granted';
  if (result.unavailable === true) return 'unavailable';
  return result.canAskAgain === false ? 'denied' : 'unknown';
}

const MICROPHONE_UNAVAILABLE = 'mic_unavailable';

function readErrorName(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const candidate = error as { name?: unknown; code?: unknown };
  return typeof candidate.name === 'string' ? candidate.name : typeof candidate.code === 'string' ? candidate.code : '';
}

/** The platform found no microphone to open (or Voice already said so). */
export function isMicrophoneUnavailableError(error: unknown): boolean {
  const name = readErrorName(error);
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return true;
  return error instanceof Error && error.message === MICROPHONE_UNAVAILABLE;
}

/**
 * The one decision on a refused microphone request. A missing device fails as unavailable without
 * the permission recovery. Capture failures retain their original cause.
 */
export function rejectRefusedMicrophone(
  permission: MicrophonePermissionResult,
  presentDenied?: (canAskAgain: boolean) => void,
): void {
  if (permission.granted) return;
  if (permission.unavailable === true) {
    throw Object.assign(new Error(MICROPHONE_UNAVAILABLE), { code: MICROPHONE_UNAVAILABLE });
  }
  if (permission.captureFailure) throw permission.captureFailure.cause;
  presentDenied?.(permission.canAskAgain === true);
  const code = 'mic_permission_denied';
  throw Object.assign(new Error(code), { code });
}

export function isPermissionDeniedMicrophoneError(error: unknown): boolean {
  if (!error) {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    message?: unknown;
    name?: unknown;
  };
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return true;
  }

  const code = typeof candidate.code === 'string' ? candidate.code : '';
  if (code === 'NotAllowedError' || code === 'PermissionDeniedError') {
    return true;
  }

  const message = typeof candidate.message === 'string'
    ? candidate.message.toLowerCase()
    : typeof error === 'string'
      ? error.toLowerCase()
      : '';
  return message.includes('permission_denied') || message.includes('permission denied');
}

/**
 * CRITICAL: Request microphone permissions BEFORE starting any audio session
 * Without this, first voice session WILL fail on iOS/Android
 *
 * Uses expo-audio (SDK 52+) - expo-av is deprecated
 */
export async function requestMicrophonePermission(): Promise<MicrophonePermissionResult> {
  try {
    if (Platform.OS === 'web') {
      // Web: Use navigator.mediaDevices API
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        // Important: Stop the stream immediately after getting permission
        stream.getTracks().forEach(track => track.stop());
        return { granted: true };
      } catch (error) {
        if (isMicrophoneUnavailableError(error)) return { granted: false, unavailable: true };
        if (isPermissionDeniedMicrophoneError(error)) return { granted: false, canAskAgain: false };
        return { granted: false, captureFailure: { cause: error } };
      }
    } else {
      // iOS and Android: Use expo-audio (SDK 52+)
      const AudioModule = await loadExpoAudioModule();
      const result = await AudioModule.requestRecordingPermissionsAsync();

      if (result.granted) {
        return { granted: true, canAskAgain: result.canAskAgain };
      }

      return { granted: false, canAskAgain: result.canAskAgain };
    }
  } catch (error) {
    return { granted: false, captureFailure: { cause: error } };
  }
}

/**
 * Check current microphone permission status without prompting
 */
export async function checkMicrophonePermission(): Promise<MicrophonePermissionResult> {
  try {
    if (Platform.OS === 'web') {
      // Web: Check permission status if available
      if ('permissions' in navigator && 'query' in navigator.permissions) {
        try {
          const result = await navigator.permissions.query({ name: 'microphone' as PermissionName });
          return {
            granted: result.state === 'granted',
            denied: result.state === 'denied',
            canAskAgain: result.state !== 'denied',
          };
        } catch {
          // Permission API not supported or microphone permission not queryable
          // We'll have to request to know
          return { granted: false, canAskAgain: true };
        }
      }
      return { granted: false, canAskAgain: true };
    } else {
      // iOS and Android: Use expo-audio (SDK 52+)
      const AudioModule = await loadExpoAudioModule();
      const result = await AudioModule.getRecordingPermissionsAsync();
      return { granted: result.granted, denied: result.status === 'denied', canAskAgain: result.canAskAgain };
    }
  } catch (error) {
    console.error('Error checking microphone permission:', error);
    return { granted: false };
  }
}

/** An ended track also means device loss on several platforms. Only an observed denial means revocation. */
export async function resolveEndedMicrophoneKind(): Promise<'mic_ended' | 'mic_permission_revoked'> {
  const permission = await checkMicrophonePermission();
  return permission.denied === true ? 'mic_permission_revoked' : 'mic_ended';
}

const DESKTOP_MICROPHONE_SETTINGS = {
  // Also allowed one by one in src-tauri/capabilities/default.json.
  macos: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  windows: 'ms-settings:privacy-microphone',
  linux: null,
} as const;

/** Opens the settings that hold this app's microphone permission; null where there are none (a browser, Linux). */
export function resolveMicrophoneSettingsOpener(): (() => Promise<unknown>) | null {
  if (Platform.OS !== 'web') return () => Linking.openSettings();
  const platform = desktopHostKind() === 'tauri' ? desktopHostPlatform() : null;
  const url = platform && DESKTOP_MICROPHONE_SETTINGS[platform];
  return url ? () => invokeDesktopHost('plugin:opener|open_url', { url }) : null;
}

export function resolveMicrophonePermissionRecovery() {
  const openSettings = resolveMicrophoneSettingsOpener();
  const desktop = isDesktopHost();
  const fallbackKey = desktop
    ? 'voiceMoments.setupMicrophoneDeniedDetailLinux'
    : 'modals.microphoneAccessRequiredBrowserInstructions';
  return {
    openSettings,
    detailKey: openSettings ? 'modals.microphoneAccessRequiredEnableInSettings' : fallbackKey,
    setupDetailKey: openSettings ? 'voiceMoments.setupMicrophoneDeniedDetail'
      : desktop ? fallbackKey : 'voiceMoments.setupMicrophoneDeniedDetailSite',
  } as const;
}

/**
 * Show appropriate error message when permission is denied
 */
export function showMicrophonePermissionDeniedAlert(canAskAgain: boolean = false) {
  const title = t('modals.microphoneAccessRequiredTitle');
  const { openSettings, detailKey } = resolveMicrophonePermissionRecovery();
  if (!openSettings) {
    Modal.alert(
      title,
      t(detailKey),
      [{ text: t('common.ok') }]
    );
    return;
  }
  // Only a phone asks again by itself; the desktop system asked once and keeps the answer.
  const message = canAskAgain && Platform.OS !== 'web'
    ? t('modals.microphoneAccessRequiredRequestPermission')
    : t(detailKey);
  Modal.alert(title, message, [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('modals.openSettings'), onPress: () => fireAndForget(openSettings(), { tag: 'microphone.openSettings' }) },
  ]);
}
