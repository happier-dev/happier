import { describe, expect, it, vi } from 'vitest';
import type { NativeCaptureShortcutSnapshot } from '@/desktop/capture/nativeCapture';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const { projectCaptureShortcutRows } = await import('./ScreenCaptureSettingsSection');

const snapshot = (overrides: Partial<NativeCaptureShortcutSnapshot> = {}): NativeCaptureShortcutSnapshot => ({
    backend: 'native' as const, availability: 'ready' as const, configureSupported: false, editing: false,
    bindings: [
        { key: 'captureShortcut' as const, requested: 'CmdOrCtrl+Shift+2', active: 'CmdOrCtrl+Shift+2', failure: null },
        { key: 'instantWindowShortcut' as const, requested: null, active: null, failure: null },
        { key: 'recordingShortcut' as const, requested: 'CmdOrCtrl+Shift+3', active: 'CmdOrCtrl+Shift+4', failure: 'conflict' as const },
        { key: 'voiceShortcut' as const, requested: null, active: null, failure: null },
    ],
    ...overrides,
});

describe('projectCaptureShortcutRows', () => {
    it('offers an unassigned Voice shortcut with the interaction supported by the backend', () => {
        expect(projectCaptureShortcutRows({ status: 'ready', value: snapshot() }, 'macos').voiceShortcut)
            .toMatchObject({ label: null, note: 'screenCapture.settings.voiceShortcutHold', editable: true });
        expect(projectCaptureShortcutRows({ status: 'ready', value: snapshot({ backend: 'portal', configureSupported: true }) }, 'linux').voiceShortcut)
            .toMatchObject({ label: null, note: 'screenCapture.settings.voiceShortcutToggle', editable: true });
        expect(projectCaptureShortcutRows({ status: 'ready', value: snapshot({ backend: 'portal' }) }, 'linux').voiceShortcut)
            .toMatchObject({ label: null, note: 'screenCapture.settings.voiceShortcutSystemSettings', editable: false });
    });

    it('shows a Voice conflict beside the binding that still works', () => {
        const value = snapshot();
        const bindings = value.bindings.map(binding => binding.key === 'voiceShortcut'
            ? { ...binding, requested: 'Ctrl+Shift+3', active: 'Ctrl+Shift+5', failure: 'conflict' as const }
            : binding);
        expect(projectCaptureShortcutRows({ status: 'ready', value: { ...value, bindings } }, 'windows').voiceShortcut)
            .toMatchObject({ label: expect.stringContaining('5'), note: 'screenCapture.settings.conflict', editable: true, removable: true });
    });
    it('shows the keys that work now and keeps the old binding visible beside a refusal', () => {
        const rows = projectCaptureShortcutRows({ status: 'ready', value: snapshot() }, 'macos');
        expect(rows.captureShortcut).toMatchObject({ label: expect.stringContaining('2'), note: null, editable: true });
        expect(rows.instantWindowShortcut).toMatchObject({ label: null, note: null, editable: true });
        expect(rows.recordingShortcut).toMatchObject({ label: expect.stringContaining('4'), note: 'screenCapture.settings.conflict' });
    });

    it('explains the instant shortcut on Wayland instead of offering a recorder that cannot bind', () => {
        expect(projectCaptureShortcutRows({ status: 'ready', value: snapshot({ backend: 'portal' }) }, 'linux').instantWindowShortcut)
            .toMatchObject({ note: 'screenCapture.settings.notOnWayland', editable: false });
    });

    it('offers no recorder before the native record answers', () => {
        expect(projectCaptureShortcutRows({ status: 'loading' }, 'macos').captureShortcut).toMatchObject({ status: 'loading', label: null, editable: false });
    });

    it.each(['unavailable', 'closed'] as const)('does not offer a recorder or claim an unset shortcut when the native backend is %s', availability => {
        expect(projectCaptureShortcutRows({ status: 'ready', value: snapshot({ availability }) }, 'macos').captureShortcut)
            .toMatchObject({ status: 'failed', label: null, editable: false });
    });
});
