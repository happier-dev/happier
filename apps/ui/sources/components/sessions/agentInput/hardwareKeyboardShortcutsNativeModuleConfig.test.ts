import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const moduleRoot = join(process.cwd(), 'modules/happier-hardware-keyboard-shortcuts');
const iosProjectRoot = join(process.cwd(), 'ios');
const require = createRequire(import.meta.url);
const hardwareKeyboardShortcutsPlugin = require('../../../../modules/happier-hardware-keyboard-shortcuts/app.plugin.js') as {
    addKotlinDispatchKeyEvent: (contents: string) => string;
    addJavaDispatchKeyEvent: (contents: string) => string;
    addSwiftPressesBegan: (contents: string) => string;
};

function countOccurrences(contents: string, needle: string): number {
    return contents.split(needle).length - 1;
}

function hasKotlinBridgeGuardInsideDispatchKeyEvent(contents: string): boolean {
    return /override\s+fun\s+dispatchKeyEvent\s*\(\s*event\s*:\s*KeyEvent\s*\)\s*:\s*Boolean\s*\{[\s\S]*?HappierHardwareKeyboardShortcutsBridge\.dispatchKeyEvent\(event,\s*currentFocus\)[\s\S]*?\n\s{2}\}/m
        .test(contents);
}

function hasJavaBridgeGuardInsideDispatchKeyEvent(contents: string): boolean {
    return /public\s+boolean\s+dispatchKeyEvent\s*\(\s*KeyEvent\s+event\s*\)\s*\{[\s\S]*?HappierHardwareKeyboardShortcutsBridge\.dispatchKeyEvent\(event,\s*getCurrentFocus\(\)\)[\s\S]*?\n\s{2}\}/m
        .test(contents);
}

function readJson(path: string): unknown {
    return JSON.parse(readFileSync(path, 'utf8'));
}

function findIosProjectFiles(): string[] {
    if (!existsSync(iosProjectRoot)) {
        return [];
    }
    return readdirSync(iosProjectRoot)
        .filter((entry) => entry.endsWith('.xcodeproj'))
        .map((entry) => join(iosProjectRoot, entry, 'project.pbxproj'))
        .filter((path) => existsSync(path));
}

describe('happier hardware keyboard shortcuts local Expo module config', () => {
    it('maps picker arrows on both native bridges and admits configured plain Enter on Android', () => {
        // Static native ABI proof; actual OS key delivery requires the native runtime check.
        const swift = readFileSync(join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'), 'utf8');
        const android = readFileSync(join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'), 'utf8');
        expect(swift).toMatch(/UIKeyboardHIDUsage.keyboardUpArrow:[\s\S]*?return "ArrowUp"/);
        expect(swift).toMatch(/UIKeyboardHIDUsage.keyboardDownArrow:[\s\S]*?return "ArrowDown"/);
        expect(android).toContain('KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"');
        expect(android).toContain('KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"');
        expect(android).toContain('val consumed = module.shouldConsumeHardwareKey(key, shift, ctrl, meta, alt, isEditableTarget)');
        expect(android).toMatch(/!shouldEmit\([^)]*\) && !consumed\) return false/);
    });
    it('leaves marked iOS text to the original responder before emitting or consuming any shortcut', () => {
        const source = readFileSync(join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'), 'utf8');
        const handler = source.match(/private func handlePresses\(receiver: AnyObject, presses: NSSet\) -> Bool \{[\s\S]*?\n  \}/)?.[0] ?? '';
        // Static native-boundary proof; UIKit IME delivery still needs the hardware release check.
        expect(handler).toMatch(/receiver as\? UITextInput[\s\S]*?markedTextRange != nil[\s\S]*?return false/);
        expect(handler.indexOf('markedTextRange')).toBeLessThan(handler.indexOf('makePayload'));
        expect(handler.indexOf('markedTextRange')).toBeLessThan(handler.indexOf('onHardwareKey(matched.payload)'));
        expect(handler).toContain('onHardwareKey(matched.payload)');
    });
    it('declares an iOS and Android app-local module package for autolinking', () => {
        const packageJson = readJson(join(moduleRoot, 'package.json'));
        const config = readJson(join(moduleRoot, 'expo-module.config.json'));

        expect(packageJson).toEqual(expect.objectContaining({
            name: 'happier-hardware-keyboard-shortcuts',
            private: true,
        }));
        expect(config).toEqual({
            name: 'HappierHardwareKeyboardShortcuts',
            platforms: ['android', 'ios'],
            android: {
                modules: ['dev.happier.hardwarekeyboardshortcuts.HappierHardwareKeyboardShortcutsModule'],
            },
            ios: {
                modules: ['HappierHardwareKeyboardShortcutsModule'],
            },
        });
    });

    it('intercepts both single-line and multiline iOS text inputs through the shared hardware command table', () => {
        const swiftSource = readFileSync(
            join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );

        expect(swiftSource).toContain('RCTUITextView');
        expect(swiftSource).toContain('RCTUITextField');
        expect(swiftSource).toContain('pressesBegan');
        expect(swiftSource).toContain('UIKeyboardHIDUsage.keyboardReturnOrEnter');
        expect(swiftSource).toContain('UIKeyboardHIDUsage.keypadEnter');
        expect(swiftSource).toContain('flags.contains(.shift)');
        expect(swiftSource).toContain('Events("hardwareKey", "shiftEnter")');
        expect(swiftSource).toContain('AsyncFunction("setHardwareKeyEventsEnabled")');
        expect(swiftSource).toContain('AsyncFunction("setHardwareKeyConsumableEventSignatures")');
        expect(swiftSource).toContain('AsyncFunction("setShiftEnterEnabled")');
        expect(swiftSource).toContain('sendEvent("hardwareKey"');
        expect(swiftSource).toContain('"modifiers"');
        expect(swiftSource).toContain('"repeat"');
        expect(swiftSource).toContain('"target"');
        expect(swiftSource).not.toContain('RCTKeyCommands');
    });

    it('keeps native text-input interception limited to v1 shortcut keys', () => {
        const swiftSource = readFileSync(
            join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );
        const androidBridgeSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'),
            'utf8',
        );

        // iOS emits only a configured signature or the legacy pure Shift+Enter.
        expect(swiftSource).toMatch(/guard genericMatch \|\| legacyMatch else/);
        expect(swiftSource).not.toContain('key.hasPrefix("Arrow")');
        expect(swiftSource).not.toContain('key == "Tab"');
        expect(androidBridgeSource).toContain('key == "Enter" -> shift || ctrl || meta');
        expect(androidBridgeSource).not.toContain('key.startsWith("Arrow")');
        expect(androidBridgeSource).not.toContain('key == "Tab"');
    });

    it('projects the canonical Mod+K shortcut through both native hardware-key bridges', () => {
        const swiftSource = readFileSync(
            join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );
        const androidBridgeSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'),
            'utf8',
        );

        expect(swiftSource).toContain('UIKeyboardHIDUsage.keyboardK');
        expect(swiftSource).toContain('normalizedPrintableKey');
        expect(swiftSource).toContain('return "k"');
        expect(swiftSource).toContain('return "KeyK"');
        expect(androidBridgeSource).toContain('KeyEvent.KEYCODE_K -> "k"');
        expect(androidBridgeSource).toContain('KeyEvent.KEYCODE_K -> "KeyK"');
        expect(androidBridgeSource).toContain('normalizedPrintableKey');
    });

    it('keeps legacy iOS Shift+Enter consumption separate from generic native shortcuts', () => {
        const swiftSource = readFileSync(
            join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );

        expect(swiftSource).toContain('HardwareKeyboardShortcutMode');
        expect(swiftSource).toContain('setLegacyShiftEnterEnabled');
        expect(swiftSource).toContain('let hasLegacyShiftEnter = activeModes.contains(.legacyShiftEnter)');
        expect(swiftSource).toContain('hasLegacyShiftEnter && normalizedKey == "Enter" && shift && !ctrl && !meta && !alt');
        expect(swiftSource).toMatch(/hasGenericMode && isConsumableSignature\(/);
    });

    it('does not consume generic iOS hardware keys unless the registry configured a matching native-consumable signature', () => {
        const swiftSource = readFileSync(
            join(moduleRoot, 'ios/HappierHardwareKeyboardShortcutsModule.swift'),
            'utf8',
        );

        expect(swiftSource).toContain('nativeConsumableEventSignatures');
        expect(swiftSource).toContain('Self.compileConsumableSignatures(nativeConsumableEventSignatures)');
        // The configured set decides both ways: its parsed key masks, or the signature it could not parse.
        expect(swiftSource).toMatch(/func isConsumableSignature\([\s\S]*?consumableKeyMasks\[key\][\s\S]*?return unparsedConsumableSignatures\.contains\(/);
        expect(swiftSource).not.toContain('if key == "Escape" {\n      return true');
    });

    it('does not consume Android key events when there is no live module listener or matching native-consumable signature', () => {
        const androidModuleSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsModule.kt'),
            'utf8',
        );
        const androidBridgeSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'),
            'utf8',
        );

        expect(androidModuleSource).toContain('OnStartObserving("hardwareKey")');
        expect(androidModuleSource).toContain('OnStopObserving("hardwareKey")');
        expect(androidModuleSource).toContain('canReceiveHardwareKeyEvents()');
        expect(androidModuleSource).toContain('setHardwareKeyConsumableEventSignatures');
        expect(androidBridgeSource).toContain('!module.canReceiveHardwareKeyEvents()');
        expect(androidBridgeSource).toContain('val module = moduleRef?.get() ?: return false');
        expect(androidBridgeSource).toContain('val payload = HashMap<String, Any>');
        expect(androidBridgeSource.indexOf('val module = moduleRef?.get() ?: return false'))
            .toBeLessThan(androidBridgeSource.indexOf('val payload = HashMap<String, Any>'));
        expect(androidBridgeSource).toContain('module.emitHardwareKey(payload)');
        expect(androidBridgeSource).toMatch(/val consumed = module\.shouldConsumeHardwareKey\([\s\S]*?return consumed/);
        expect(androidBridgeSource).not.toContain('if (key == "Escape") return true');
    });

    it('adds Android module and config-plugin files for Activity dispatchKeyEvent integration', () => {
        const androidModuleSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsModule.kt'),
            'utf8',
        );
        const androidBridgeSource = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hardwarekeyboardshortcuts/HappierHardwareKeyboardShortcutsBridge.kt'),
            'utf8',
        );
        const pluginSource = readFileSync(join(moduleRoot, 'app.plugin.js'), 'utf8');
        const appConfigSource = readFileSync(join(process.cwd(), 'app.config.js'), 'utf8');

        expect(androidModuleSource).toContain('Name("HappierHardwareKeyboardShortcuts")');
        const declaredEvents = androidModuleSource.match(/\bEvents\(([^)]*)\)/)?.[1];
        expect(declaredEvents).toContain('"hardwareKey"');
        expect(declaredEvents).toContain('"hardwareKeyboardPresenceChanged"');
        expect(androidModuleSource).toContain('AsyncFunction("setHardwareKeyEventsEnabled")');
        expect(androidBridgeSource).toContain('dispatchKeyEvent(event: KeyEvent, focusedView: View?)');
        expect(androidBridgeSource).toContain('KeyCharacterMap.VIRTUAL_KEYBOARD');
        expect(androidBridgeSource).toContain('InputDevice.SOURCE_KEYBOARD');
        expect(androidBridgeSource).toContain('"modifiers"');
        expect(androidBridgeSource).toContain('"target"');
        expect(androidBridgeSource).toContain('focusedView?.onCheckIsTextEditor() == true');
        expect(pluginSource).toContain('withMainActivity');
        expect(appConfigSource).toContain('happier-hardware-keyboard-shortcuts');
    });

    it('installs the responder once in the Expo Swift AppDelegate and forwards the press', () => {
        const fixture = readFileSync(join(process.cwd(), 'tools/plugins/fixtures/expo55/AppDelegate.swift'), 'utf8');
        const transformed = hardwareKeyboardShortcutsPlugin.addSwiftPressesBegan(fixture);

        expect(transformed).toMatch(/^internal import HappierHardwareKeyboardShortcuts$/m);
        expect(transformed).toMatch(/class AppDelegate: ExpoAppDelegate \{\s+override func pressesBegan[^\n]*\n\s+HappierHardwareKeyboardShortcutsModule.observeUnhandledPresses\(presses\)\s+super.pressesBegan\(presses, with: event\)/);
        expect(hardwareKeyboardShortcutsPlugin.addSwiftPressesBegan(transformed)).toBe(transformed);
    });

    describe('Android MainActivity config plugin transforms', () => {
        const legacyBridgeCall = 'HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event)';
        const kotlinBridgeCall = 'HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event, currentFocus)';
        const javaBridgeCall = 'HappierHardwareKeyboardShortcutsBridge.dispatchKeyEvent(event, getCurrentFocus())';

        it('adds a Kotlin dispatchKeyEvent override when MainActivity has no override', () => {
            const fixture = [
                'package dev.happier.app',
                '',
                'import expo.modules.ReactActivityDelegateWrapper',
                '',
                'class MainActivity : ReactActivity() {',
                '  override fun getMainComponentName(): String = "main"',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture);

            expect(transformed).toContain('import android.view.KeyEvent');
            expect(transformed).toContain('import dev.happier.hardwarekeyboardshortcuts.HappierHardwareKeyboardShortcutsBridge');
            expect(countOccurrences(transformed, kotlinBridgeCall)).toBe(1);
            expect(hasKotlinBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed).toContain('return super.dispatchKeyEvent(event)');
        });

        it('injects the bridge guard into an existing Kotlin dispatchKeyEvent override', () => {
            const fixture = [
                'package dev.happier.app',
                '',
                'import android.view.KeyEvent',
                '',
                'class MainActivity : ReactActivity() {',
                '  override fun dispatchKeyEvent(event: KeyEvent): Boolean {',
                '    if (event.keyCode == KeyEvent.KEYCODE_MENU) {',
                '      return true',
                '    }',
                '    return super.dispatchKeyEvent(event)',
                '  }',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture);

            expect(countOccurrences(transformed, 'override fun dispatchKeyEvent(event: KeyEvent): Boolean')).toBe(1);
            expect(countOccurrences(transformed, kotlinBridgeCall)).toBe(1);
            expect(hasKotlinBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed.indexOf(kotlinBridgeCall)).toBeLessThan(transformed.indexOf('event.keyCode == KeyEvent.KEYCODE_MENU'));
        });

        it('keeps Kotlin MainActivity unchanged when it is already patched', () => {
            const fixture = hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent([
                'package dev.happier.app',
                '',
                'class MainActivity : ReactActivity() {',
                '}',
                '',
            ].join('\n'));

            expect(hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture)).toBe(fixture);
            expect(hasKotlinBridgeGuardInsideDispatchKeyEvent(fixture)).toBe(true);
        });

        it('upgrades the legacy Kotlin bridge guard without duplicating dispatch', () => {
            const fixture = [
                'package dev.happier.app',
                'class MainActivity : ReactActivity() {',
                '  override fun dispatchKeyEvent(event: KeyEvent): Boolean {',
                `    if (${legacyBridgeCall}) return true`,
                '    return super.dispatchKeyEvent(event)',
                '  }',
                '}',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture);

            expect(countOccurrences(transformed, kotlinBridgeCall)).toBe(1);
            expect(countOccurrences(transformed, legacyBridgeCall)).toBe(0);
        });

        it('does not treat an unrelated Kotlin bridge call as an existing dispatch override patch', () => {
            const fixture = [
                'package dev.happier.app',
                '',
                'class MainActivity : ReactActivity() {',
                '  fun debugHardwareKeyboardBridge() {',
                `    println("${legacyBridgeCall}")`,
                '  }',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture);

            expect(hasKotlinBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed).toContain(`println("${legacyBridgeCall}")`);
        });

        it('fails loudly when Kotlin MainActivity cannot be patched safely', () => {
            expect(() => hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent('package dev.happier.app\n'))
                .toThrow(/Unable to patch Kotlin MainActivity.*dispatchKeyEvent/);
        });

        it('fails loudly instead of duplicating an unsupported Kotlin dispatchKeyEvent override', () => {
            const fixture = [
                'package dev.happier.app',
                '',
                'import android.view.KeyEvent',
                '',
                'class MainActivity : ReactActivity() {',
                '  override fun dispatchKeyEvent(keyEvent: KeyEvent): Boolean {',
                '    return super.dispatchKeyEvent(keyEvent)',
                '  }',
                '}',
                '',
            ].join('\n');

            expect(() => hardwareKeyboardShortcutsPlugin.addKotlinDispatchKeyEvent(fixture))
                .toThrow(/Unable to patch Kotlin MainActivity.*dispatchKeyEvent/);
        });

        it('adds a Java dispatchKeyEvent override when MainActivity has no override', () => {
            const fixture = [
                'package dev.happier.app;',
                '',
                'import android.os.Bundle;',
                '',
                'public class MainActivity extends ReactActivity {',
                '  @Override',
                '  protected String getMainComponentName() {',
                '    return "main";',
                '  }',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture);

            expect(transformed).toContain('import android.view.KeyEvent;');
            expect(transformed).toContain('import dev.happier.hardwarekeyboardshortcuts.HappierHardwareKeyboardShortcutsBridge;');
            expect(countOccurrences(transformed, javaBridgeCall)).toBe(1);
            expect(hasJavaBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed).toContain('return super.dispatchKeyEvent(event);');
        });

        it('injects the bridge guard into an existing Java dispatchKeyEvent override', () => {
            const fixture = [
                'package dev.happier.app;',
                '',
                'import android.view.KeyEvent;',
                '',
                'public class MainActivity extends ReactActivity {',
                '  @Override',
                '  public boolean dispatchKeyEvent(KeyEvent event) {',
                '    if (event.getKeyCode() == KeyEvent.KEYCODE_MENU) {',
                '      return true;',
                '    }',
                '    return super.dispatchKeyEvent(event);',
                '  }',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture);

            expect(countOccurrences(transformed, 'public boolean dispatchKeyEvent(KeyEvent event)')).toBe(1);
            expect(countOccurrences(transformed, javaBridgeCall)).toBe(1);
            expect(hasJavaBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed.indexOf(javaBridgeCall)).toBeLessThan(transformed.indexOf('event.getKeyCode() == KeyEvent.KEYCODE_MENU'));
        });

        it('keeps Java MainActivity unchanged when it is already patched', () => {
            const fixture = hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent([
                'package dev.happier.app;',
                '',
                'public class MainActivity extends ReactActivity {',
                '}',
                '',
            ].join('\n'));

            expect(hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture)).toBe(fixture);
            expect(hasJavaBridgeGuardInsideDispatchKeyEvent(fixture)).toBe(true);
        });

        it('upgrades the legacy Java bridge guard without duplicating dispatch', () => {
            const fixture = [
                'package dev.happier.app;',
                'public class MainActivity extends ReactActivity {',
                '  public boolean dispatchKeyEvent(KeyEvent event) {',
                `    if (${legacyBridgeCall}) return true;`,
                '    return super.dispatchKeyEvent(event);',
                '  }',
                '}',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture);

            expect(countOccurrences(transformed, javaBridgeCall)).toBe(1);
            expect(countOccurrences(transformed, legacyBridgeCall)).toBe(0);
        });

        it('does not treat an unrelated Java bridge call as an existing dispatch override patch', () => {
            const fixture = [
                'package dev.happier.app;',
                '',
                'public class MainActivity extends ReactActivity {',
                '  public void debugHardwareKeyboardBridge() {',
                `    System.out.println("${legacyBridgeCall}");`,
                '  }',
                '}',
                '',
            ].join('\n');

            const transformed = hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture);

            expect(hasJavaBridgeGuardInsideDispatchKeyEvent(transformed)).toBe(true);
            expect(transformed).toContain(`System.out.println("${legacyBridgeCall}");`);
        });

        it('fails loudly when Java MainActivity cannot be patched safely', () => {
            expect(() => hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent('package dev.happier.app;\n'))
                .toThrow(/Unable to patch Java MainActivity.*dispatchKeyEvent/);
        });

        it('fails loudly instead of duplicating an unsupported Java dispatchKeyEvent override', () => {
            const fixture = [
                'package dev.happier.app;',
                '',
                'import android.view.KeyEvent;',
                '',
                'public class MainActivity extends ReactActivity {',
                '  @Override',
                '  public boolean dispatchKeyEvent(KeyEvent keyEvent) {',
                '    return super.dispatchKeyEvent(keyEvent);',
                '  }',
                '}',
                '',
            ].join('\n');

            expect(() => hardwareKeyboardShortcutsPlugin.addJavaDispatchKeyEvent(fixture))
                .toThrow(/Unable to patch Java MainActivity.*dispatchKeyEvent/);
        });
    });

    it('does not keep the legacy app-target RCTKeyCommands bridge registered alongside the Expo module', () => {
        const legacyModulePath = join(iosProjectRoot, 'Happierinternaldev/HappierHardwareKeyboardShortcuts.m');

        expect(existsSync(legacyModulePath)).toBe(false);

        for (const projectPath of findIosProjectFiles()) {
            const projectFile = readFileSync(projectPath, 'utf8');
            expect(projectFile).not.toContain('HappierHardwareKeyboardShortcuts.m');
        }
    });
});
