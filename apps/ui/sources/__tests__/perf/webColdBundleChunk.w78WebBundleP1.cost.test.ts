import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const UI_SOURCES = resolve(__dirname, '../..');

function readSource(relPath: string): string {
    return readFileSync(resolve(UI_SOURCES, relPath), 'utf8');
}

function hasValueImportFrom(source: string, specifier: string): boolean {
    const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*?from\\s+['"]${escaped}['"]`, 'm');
    return re.test(source);
}

function hasDynamicImportOrRequire(source: string, specifier: string): boolean {
    const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:(?<!typeof\\s+)import|require)\\(\\s*['"]${escaped}['"]\\s*\\)`);
    return re.test(source);
}

describe('W78 Web Cold Bundle & Chunk P1 cost contracts', () => {
    it('keeps the full Design entry out of the common plugin surface host', async () => {
        const host = readSource('components/plugins/surfaces/PluginSurfaceHost.tsx');
        expect(hasValueImportFrom(host, '@happier-dev/plugins-design')).toBe(false);
        const { DESIGN_HOME_ID } = await import('@happier-dev/plugins-design/action-ids');
        expect(DESIGN_HOME_ID).toBe('design-home');
    });

    it('keeps the root @happier-dev/plugins-design barrel out of all non-test apps/ui sources', () => {
        const rootImport = /(?:^\s*import\s+[^;]*?from\s+['"]@happier-dev\/plugins-design['"]|\bimport\(\s*['"]@happier-dev\/plugins-design['"]\s*\))/mu;
        const violations: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = resolve(dir, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name === '__tests__') continue;
                    walk(full);
                } else if (/\.[cm]?tsx?$/u.test(entry.name) && !entry.name.includes('.test.') && !entry.name.includes('.spec.')) {
                    const src = readFileSync(full, 'utf8');
                    if (rootImport.test(src)) {
                        violations.push(relative(UI_SOURCES, full).replaceAll('\\', '/'));
                    }
                }
            }
        };
        walk(UI_SOURCES);
        expect(violations).toEqual([]);
    });

    it('keeps runtime value imports of the root @happier-dev/protocol barrel out of all non-test apps/ui sources', () => {
        const rootFromImportOrExport = /^\s*(?:import|export)\s+(?!type\b)[^;'"]*?\bfrom\s+['"]@happier-dev\/protocol['"]/gmu;
        const rootSideEffectImport = /^\s*import\s+['"]@happier-dev\/protocol['"]/mu;
        const pureBracedClause = /^\s*(?:import|export)\s+\{([^}]*)\}\s*from\b/u;
        const violations: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = resolve(dir, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name === '__tests__') continue;
                    walk(full);
                } else if (/\.[cm]?tsx?$/u.test(entry.name) && !entry.name.includes('.test.') && !entry.name.includes('.spec.')) {
                    const src = readFileSync(full, 'utf8');
                    let hasViolation = rootSideEffectImport.test(src) || hasDynamicImportOrRequire(src, '@happier-dev/protocol');
                    if (!hasViolation) {
                        for (const match of src.matchAll(rootFromImportOrExport)) {
                            const braced = pureBracedClause.exec(match[0]);
                            const parts = braced?.[1]?.split(',').map((part) => part.trim()).filter(Boolean) ?? [];
                            if (braced && parts.length > 0 && parts.every((part) => /^type\s+/u.test(part))) {
                                continue;
                            }
                            hasViolation = true;
                            break;
                        }
                    }
                    if (hasViolation) {
                        violations.push(relative(UI_SOURCES, full).replaceAll('\\', '/'));
                    }
                }
            }
        };
        walk(UI_SOURCES);
        expect(violations).toEqual([]);
    });

    it('keeps @happier-dev/plugins-triage/manifest out of pluginSurfaceActionDispatch', async () => {
        const dispatch = readSource('components/plugins/surfaces/pluginSurfaceActionDispatch.ts');
        expect(hasValueImportFrom(dispatch, '@happier-dev/plugins-triage/manifest')).toBe(false);
        const { TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 } = await import('@happier-dev/protocol/actions/internalTaskActionIdsV1');
        expect(TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1).toBe('tasks/copy-job-v1');
    });

    it('W78-1a: eliminates native-only AppShell deferred runtimes (33 iOS widget/LA modules, expo-widgets, push priming) via .web.tsx siblings without perturbing AuthenticatedAppRuntimeMounts', async () => {
        for (const rel of [
            'activity/adapters/ios/runtime/ActivitySurfacesRuntime.web.tsx',
            'components/appShell/runtime/NativeMemoryPressureRuntime.web.tsx',
            'activity/notifications/permission/PushNotificationPermissionPrimingRuntime.web.tsx',
        ]) {
            const p = resolve(UI_SOURCES, rel);
            expect(existsSync(p), `${rel} must exist`).toBe(true);
            const src = readFileSync(p, 'utf8');
            expect(hasValueImportFrom(src, 'expo-widgets')).toBe(false);
            expect(hasDynamicImportOrRequire(src, 'expo-notifications')).toBe(false);
            expect(hasDynamicImportOrRequire(src, '@/components/markdown/mermaidWebViewRuntime')).toBe(false);
        }
        const iosWeb = await import('@/activity/adapters/ios/runtime/ActivitySurfacesRuntime.web');
        const memWeb = await import('@/components/appShell/runtime/NativeMemoryPressureRuntime.web');
        const pushWeb = await import('@/activity/notifications/permission/PushNotificationPermissionPrimingRuntime.web');
        expect(iosWeb.ActivitySurfacesRuntime()).toBeNull();
        expect(memWeb.NativeMemoryPressureRuntime()).toBeNull();
        expect(pushWeb.PushNotificationPermissionPrimingRuntime()).toBeNull();
    });

    it('W78-1b: eliminates mermaidWebViewRuntime and 2.68 MiB mermaidWebViewBundle.generated.bundle via memoryPressureCoordinator.web.ts', async () => {
        const webPath = resolve(UI_SOURCES, 'sync/runtime/memoryPressureCoordinator.web.ts');
        expect(existsSync(webPath)).toBe(true);
        const src = readFileSync(webPath, 'utf8');
        expect(hasDynamicImportOrRequire(src, '@/components/markdown/mermaidWebViewRuntime')).toBe(false);
        expect(hasDynamicImportOrRequire(src, '@/components/ui/media/pdf/pdfjsWebViewRuntime')).toBe(false);
        expect(hasDynamicImportOrRequire(src, '@/components/ui/code/editor/bridge/codemirrorWebViewRuntime')).toBe(false);
        expect(hasDynamicImportOrRequire(src, '@/components/ui/markdown/editor/bridge/tiptapWebViewRuntime')).toBe(false);
        expect(hasDynamicImportOrRequire(src, '@/components/terminal/xterm/webview/xtermWebViewRuntime')).toBe(false);
        expect(hasDynamicImportOrRequire(src, '@/components/stream/renderers/webview/html')).toBe(false);
        expect(hasDynamicImportOrRequire(src, 'expo-image')).toBe(false);
        const mod = await import('@/sync/runtime/memoryPressureCoordinator.web');
        const disposeDefault = mod.installDefaultNativeMemoryPressureShedders();
        const disposeCustom = mod.registerNativeMemoryPressureShedder({ id: 'test', shed: () => {} });
        expect(typeof disposeDefault).toBe('function');
        expect(typeof disposeCustom).toBe('function');
        disposeDefault();
        disposeCustom();
    });

    it('W78-2: eliminates createNativeSshBridge and @happier-dev/ssh-native from web bundles via platform host splits', async () => {
        const bridgeFactory = readSource('components/systemTasks/createSystemTaskBridge.ts');
        expect(hasValueImportFrom(bridgeFactory, './createNativeSshBridge')).toBe(false);

        const webBridgeHostPath = resolve(UI_SOURCES, 'components/systemTasks/createNativeSshBridgeHost.web.ts');
        expect(existsSync(webBridgeHostPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(webBridgeHostPath, 'utf8'), './createNativeSshBridge')).toBe(false);

        const webBridgePath = resolve(UI_SOURCES, 'components/systemTasks/createNativeSshBridge.web.ts');
        expect(existsSync(webBridgePath)).toBe(true);
        const webBridgeSrc = readFileSync(webBridgePath, 'utf8');
        expect(hasValueImportFrom(webBridgeSrc, './remoteSshBootstrap/nativeTask')).toBe(false);
        expect(hasValueImportFrom(webBridgeSrc, '@happier-dev/ssh-native')).toBe(false);

        for (const rel of [
            'components/onboarding/capabilities/resolveWizardCapabilities.ts',
            'components/machines/add/useMachineAddPaths.ts',
            'components/systemTasks/bridges/native.ts',
            'sync/runtime/nativeSshTunnels/adapter.ts',
            'components/systemTasks/remoteSshBootstrap/nativeCommandRunner.ts',
        ]) {
            const src = readSource(rel);
            expect(hasValueImportFrom(src, '@happier-dev/ssh-native'), `${rel} must not value-import @happier-dev/ssh-native`).toBe(false);
        }

        const webSshPath = resolve(UI_SOURCES, 'platform/optionalSshNative.web.ts');
        expect(existsSync(webSshPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(webSshPath, 'utf8'), '@happier-dev/ssh-native')).toBe(false);
        const webSshMod = await import('@/platform/optionalSshNative.web');
        expect(webSshMod.getOptionalNativeSshAvailability().available).toBe(false);
        expect(webSshMod.getOptionalHappierSshNativeModuleSafe()).toBeNull();
    });

    it('W78-3: eliminates voice/modelPacks/installer.native and @happier-dev/sherpa-native from web bundles', async () => {
        const catalogHook = readSource('components/settings/localModels/useDeviceLocalModelCatalogState.ts');
        expect(hasValueImportFrom(catalogHook, '@/voice/modelPacks/installer.native')).toBe(false);

        const webInstallerHostPath = resolve(UI_SOURCES, 'voice/modelPacks/installerHost.web.ts');
        expect(existsSync(webInstallerHostPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(webInstallerHostPath, 'utf8'), './installer.native')).toBe(false);
        const webInstallerMod = await import('@/voice/modelPacks/installerHost.web');
        expect(webInstallerMod.getOptionalNativeModelPackInstaller()).toBeNull();

        const kokoroWebPath = resolve(UI_SOURCES, 'voice/kokoro/runtime/kokoroSupport.web.ts');
        expect(existsSync(kokoroWebPath)).toBe(true);
        expect(hasDynamicImportOrRequire(readFileSync(kokoroWebPath, 'utf8'), '@happier-dev/sherpa-native')).toBe(false);
        const kokoroWeb = await import('@/voice/kokoro/runtime/kokoroSupport.web');
        expect(kokoroWeb.isKokoroRuntimeSupported()).toBe(false);

        const vadWebPath = resolve(UI_SOURCES, 'voice/runtime/input/NativeSileroVadBridge.web.ts');
        expect(existsSync(vadWebPath)).toBe(true);
        const vadWebSrc = readFileSync(vadWebPath, 'utf8');
        expect(hasDynamicImportOrRequire(vadWebSrc, '@happier-dev/sherpa-native')).toBe(false);
        expect(hasDynamicImportOrRequire(vadWebSrc, '@happier-dev/audio-stream-native')).toBe(false);
        const vadWeb = await import('@/voice/runtime/input/NativeSileroVadBridge.web');
        expect(await vadWeb.resolveNativeSileroVadBridge()).toBeNull();
    });

    it('W78-4: eliminates @happier-dev/audio-stream-native from web bundles via canonical .web.ts host split', async () => {
        for (const rel of [
            'voice/session/VoiceSessionRuntime.tsx',
            'voice/dictation/voiceDictationRuntime.ts',
            'voice/runtime/voiceAudioMode.ts',
            'voice/runtime/mic/NativeMicSession.ts',
            'voice/output/playAudioBytesWithStopper.ts',
            'voice/input/DeviceSttController.ts',
        ]) {
            const src = readSource(rel);
            expect(hasValueImportFrom(src, '@happier-dev/audio-stream-native'), `${rel} must not value-import @happier-dev/audio-stream-native`).toBe(false);
        }

        const webAudioPath = resolve(UI_SOURCES, 'voice/runtime/optionalAudioStreamNative.web.ts');
        expect(existsSync(webAudioPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(webAudioPath, 'utf8'), '@happier-dev/audio-stream-native')).toBe(false);
        const webAudioMod = await import('@/voice/runtime/optionalAudioStreamNative.web');
        expect(webAudioMod.getOptionalSharedVoiceAudioSessionCoordinator()).toBeNull();
        expect(webAudioMod.createOptionalVoiceFileRecording()).toBeNull();
        expect(webAudioMod.createOptionalVoiceEncodedAudioPlayback()).toBeNull();
    });

    it('W78-5: eliminates expo-notifications and expo-task-manager from web bundles via .web.ts siblings', async () => {
        const loaderWebPath = resolve(UI_SOURCES, 'utils/platform/loadExpoNotifications.web.ts');
        expect(existsSync(loaderWebPath)).toBe(true);
        expect(hasDynamicImportOrRequire(readFileSync(loaderWebPath, 'utf8'), 'expo-notifications')).toBe(false);
        const loaderWeb = await import('@/utils/platform/loadExpoNotifications.web');
        await expect(loaderWeb.loadExpoNotifications()).rejects.toThrow('expo_notifications_unsupported_on_web');

        const wakeWebPath = resolve(UI_SOURCES, 'activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask.web.ts');
        expect(existsSync(wakeWebPath)).toBe(true);
        const wakeWebSrc = readFileSync(wakeWebPath, 'utf8');
        expect(hasDynamicImportOrRequire(wakeWebSrc, 'expo-notifications')).toBe(false);
        expect(hasDynamicImportOrRequire(wakeWebSrc, 'expo-task-manager')).toBe(false);
        const wakeWeb = await import('@/activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask.web');
        expect(wakeWeb.defineSessionChangedBackgroundWakeTask()).toEqual({ status: 'skipped_platform' });
        expect(await wakeWeb.syncSessionChangedBackgroundWakeTaskRegistration()).toEqual({
            status: 'already_unregistered',
            reason: 'platform_unsupported',
        });
    });

    it('W78-6: eliminates expo-store-review, expo-local-authentication, expo-secure-store, and capturePressedElement.native from web bundles', async () => {
        const reviewWebPath = resolve(UI_SOURCES, 'utils/system/requestReview.web.ts');
        expect(existsSync(reviewWebPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(reviewWebPath, 'utf8'), 'expo-store-review')).toBe(false);
        const reviewWebMod = await import('@/utils/system/requestReview.web');
        expect(await reviewWebMod.canRequestReview()).toBe(false);

        const recoverySrc = readSource('components/settings/account/useRecoveryKeyDisclosure.ts');
        expect(hasDynamicImportOrRequire(recoverySrc, 'expo-local-authentication')).toBe(false);
        const unlockWebPath = resolve(UI_SOURCES, 'components/settings/account/unlockPhoneRecoveryKey.web.ts');
        expect(existsSync(unlockWebPath)).toBe(true);
        expect(hasDynamicImportOrRequire(readFileSync(unlockWebPath, 'utf8'), 'expo-local-authentication')).toBe(false);
        const unlockWebMod = await import('@/components/settings/account/unlockPhoneRecoveryKey.web');
        expect(await unlockWebMod.unlockPhoneRecoveryKey(() => true)).toBe('failed');
        expect(await unlockWebMod.unlockPhoneRecoveryKey(() => false)).toBe('cancelled');

        const warmKeyWebPath = resolve(UI_SOURCES, 'sync/domains/state/warmCacheEncryptionKey.web.ts');
        expect(existsSync(warmKeyWebPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(warmKeyWebPath, 'utf8'), 'expo-secure-store')).toBe(false);
        const warmKeyWebMod = await import('@/sync/domains/state/warmCacheEncryptionKey.web');
        expect(await warmKeyWebMod.prepareWarmCacheEncryptionKey()).toEqual({
            kind: 'unavailable',
            reason: 'unsupported-platform',
        });

        const secureWebPath = resolve(UI_SOURCES, 'auth/storage/nativeSecureStoreWithDevFallback.web.ts');
        expect(existsSync(secureWebPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(secureWebPath, 'utf8'), 'expo-secure-store')).toBe(false);

        const stepStage = readSource('components/ui/motion/stepMotion/StepMotionStage.tsx');
        expect(hasValueImportFrom(stepStage, './capturePressedElement.native')).toBe(false);
        const stepLayer = readSource('components/ui/motion/stepMotion/StepMotionLayer.tsx');
        expect(hasValueImportFrom(stepLayer, './capturePressedElement.native')).toBe(false);
        const captureWebPath = resolve(UI_SOURCES, 'components/ui/motion/stepMotion/capturePressedElementHost.web.ts');
        expect(existsSync(captureWebPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(captureWebPath, 'utf8'), './capturePressedElement.native')).toBe(false);
    });

    it('W78-7: eliminates nativeCryptoWorker.native.ts from web bundles via .web.ts siblings', () => {
        const xwingWebPath = resolve(UI_SOURCES, 'sync/encryption/nativeCryptoWorker/openContextualXWingBox.web.ts');
        expect(existsSync(xwingWebPath)).toBe(true);
        expect(hasDynamicImportOrRequire(readFileSync(xwingWebPath, 'utf8'), './nativeCryptoWorker.native')).toBe(false);

        const sessionMsgWebPath = resolve(UI_SOURCES, 'sync/encryption/sessionMessageContent.web.ts');
        expect(existsSync(sessionMsgWebPath)).toBe(true);
        expect(hasValueImportFrom(readFileSync(sessionMsgWebPath, 'utf8'), './nativeCryptoWorker/nativeCryptoWorker.native')).toBe(false);
    });
});
