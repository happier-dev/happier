import Color from 'color';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { readBrowserMaterialVariables, resolveBrowserMaterialPaint } from '@/dev/testkit/glassBackdrop';
import { resolveGlassPresentationVariables } from '@/components/ui/glass/glassDocumentPresentation';
import { hasTranslation, setPreferredLanguageFromSettings, tLoose } from '@/text';

import { PersonalHomeSetupSurface } from './PersonalHomeSetupSurface';
import { CapacityRing } from '@/components/ui/progress/CapacityRing';
import { sanitizePersonalHomeDiagnosticMessage } from './PersonalHomeDiagnosticDetails';
import type { PersonalHomeBootstrapSnapshot } from '../bootstrap/personalHomeBootstrapTypes';
import type { SystemTaskRunState } from '@/components/systemTasks/types';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';

vi.mock('react-native', async () => {
    // Import the boundary factory directly: the barrel's render helpers also import react-native.
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const snapshot: PersonalHomeBootstrapSnapshot = {
    shouldGateShell: true,
    homeReady: false,
    daemonReady: false,
    phase: 'ensuring-home',
    daemonState: 'not-started',
    action: 'none',
};

describe('PersonalHomeSetupSurface', () => {
    it('names the bootstrap acquisition failure after a successful status recheck replaces the active task', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface
            snapshot={{ ...snapshot, phase: 'blocked', action: 'retry', detail: {
                code: 'cli_acquisition_verifying_failed', message: 'diagnostic URL', retryable: true,
            } }}
            activeTask={{ taskId: 'readback', status: 'succeeded', currentStepId: null, latestMessage: null,
                awaitingInput: false, cancelRequested: false, events: [], result: {
                    protocolVersion: 1, taskId: 'readback', ok: true,
                } }}
        />);
        expect(screen.findByTestId('personal-home-bootstrap-phase')?.props.children)
            .toBe(tLoose('cliAcquisitionProgress.acquisitionVerificationFailed'));
        expect(screen.getTextContent()).not.toContain('diagnostic URL');
    });

    it('shows acquisition bytes without advancing readiness milestones, and clears them after completion', async () => {
        const activeTask: SystemTaskRunState = {
            taskId: 'acquire', status: 'running', currentStepId: 'setup.thisComputer.ensureCli',
            latestMessage: null, awaitingInput: false, cancelRequested: false, result: null,
            events: [{ protocolVersion: 1, taskId: 'acquire', tsMs: 1, type: 'cli.acquisition.progress',
                data: { phase: 'downloading', receivedBytes: 1024, totalBytes: 2048 } }],
        };
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={snapshot} activeTask={activeTask} />);
        expect(screen.findByTestId('personal-home-bootstrap-download-progress')).not.toBeNull();
        expect(screen.getTextContent()).toContain(formatHappierDataBytes(1024, { kind: 'storage' }));
        expect(screen.getTextContent()).toContain(formatHappierDataBytes(2048, { kind: 'storage' }));
        expect(screen.findByTestId('personal-home-bootstrap-progress')?.props.accessibilityValue).toEqual({ min: 0, max: 5, now: 0 });
        await screen.update(<PersonalHomeSetupSurface snapshot={snapshot} activeTask={{
            ...activeTask, status: 'succeeded', result: { protocolVersion: 1, taskId: 'acquire', ok: true },
        }} />);
        expect(screen.findByTestId('personal-home-bootstrap-download-progress')).toBeNull();
    });

    it('redacts explicit secrets without hiding ordinary custody and credential failure prose', () => {
        expect(sanitizePersonalHomeDiagnosticMessage('seed custody is unavailable')).toBe('seed custody is unavailable');
        expect(sanitizePersonalHomeDiagnosticMessage('credential persistence failed')).toBe('credential persistence failed');
        expect(sanitizePersonalHomeDiagnosticMessage('seed=abcdef0123456789abcdef0123456789')).toBe('seed=[redacted]');
        expect(sanitizePersonalHomeDiagnosticMessage('authorization=opaque-value')).toBe('authorization=[redacted]');
        expect(sanitizePersonalHomeDiagnosticMessage('Authorization: Bearer top-secret-token')).toBe('Authorization: Bearer [redacted]');
    });

    it('resolves every setup label through the canonical translation catalog', () => {
        const keys = [
            'title',
            'ensuringHomeStatus',
            'preparingComputerStatus',
            'blockedStatus',
            'readyStatus',
            'failureBody',
            'profileRecoveryBody',
            'computerRecoveryBody',
            'useExisting',
            'useExistingDetail',
            'useAnother',
            'useAnotherDetail',
        ];

        for (const key of keys) {
            expect(hasTranslation(`personalHome.bootstrap.${key}`)).toBe(true);
        }

        setPreferredLanguageFromSettings('de');
        try {
            expect(tLoose('personalHome.bootstrap.title')).not.toBe('personalHome.bootstrap.title');
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('renders one stable operational frame with one live status and the Loading planet\'s mark', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={snapshot} />);
        expect(screen.findByTestId('personal-home-setup-surface')).not.toBeNull();
        expect(screen.findByTestId('personal-home-bootstrap-phase')).not.toBeNull();
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-mark')).toHaveLength(1);
        expect(screen.findByTestId('personal-home-bootstrap-progress')?.props.accessibilityValue).toEqual({ min: 0, max: 5, now: 0 });
    });

    it('preserves factual milestone progress even within the same setup phase', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={{ ...snapshot,
            progressMilestones: { runtimeHealthy: true, identityVerified: false, authenticated: false, signupClosed: false },
        }} />);
        expect(screen.findByTestId('personal-home-bootstrap-progress')?.props.accessibilityValue).toEqual({ min: 0, max: 5, now: 1 });
        expect(screen.root.findByType(CapacityRing).props.ratio).toBe(1 / 5);
        await screen.update(<PersonalHomeSetupSurface snapshot={{ ...snapshot,
            progressMilestones: { runtimeHealthy: true, identityVerified: true, authenticated: true, signupClosed: false },
        }} />);
        expect(screen.findByTestId('personal-home-bootstrap-progress')?.props.accessibilityValue).toEqual({ min: 0, max: 5, now: 3 });
        expect(screen.root.findByType(CapacityRing).props.ratio).toBe(3 / 5);
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-mark')).toHaveLength(1);
    });

    it('names the Personal Home while checking instead of showing a generic loading label', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={{ ...snapshot, phase: 'checking' }} />);
        const text = screen.getTextContent();

        expect(text).toContain(tLoose('personalHome.bootstrap.checkingStatus'));
        expect(text).not.toContain(tLoose('common.loading'));
    });

    it('exposes retry/details for failure', async () => {
        const failed: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: { code: 'auth', message: 'Needs attention', retryable: true },
        };
        const screen = await renderScreen(
            <PersonalHomeSetupSurface snapshot={failed} onRetry={() => {}} onOpenDetails={() => {}} />,
        );
        expect(screen.findByTestId('personal-home-bootstrap-retry')).not.toBeNull();
        expect(screen.findByTestId('personal-home-bootstrap-details')).not.toBeNull();
    });

    it('lists every step with where it stands, keeps the finished ones and marks the one setup failed at', async () => {
        const progressMilestones = { runtimeHealthy: true, identityVerified: true, authenticated: false, signupClosed: false };
        const title = (key: string) => tLoose(`personalHome.bootstrap.steps.${key}`) as string;
        const row = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => (
            screen.findByTestId(`personal-home-bootstrap-steps-row-${id}`)
        );
        const statusOf = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => (
            row(screen, id)!.findAll((node) => [tLoose('common.done'), tLoose('common.running'), tLoose('common.error')]
                .includes(node.props.children)).at(-1)?.props.children ?? null
        );
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={{ ...snapshot, progressMilestones }} />);
        for (const key of ['runtimeHealthy', 'identityVerified', 'authenticated', 'signupClosed', 'daemonReady']) {
            expect(screen.getTextContent()).toContain(title(key));
        }
        expect(statusOf(screen, 'identity-verified')).toBe(tLoose('common.done'));
        expect(statusOf(screen, 'authenticated')).toBe(tLoose('common.running'));
        expect(statusOf(screen, 'signup-closed')).toBeNull();

        await screen.update(<PersonalHomeSetupSurface
            snapshot={{ ...snapshot, progressMilestones, phase: 'blocked', action: 'retry', detail: { code: 'auth', message: 'no token', retryable: true } }}
            onRetry={() => {}}
        />);
        expect(statusOf(screen, 'runtime-healthy')).toBe(tLoose('common.done'));
        expect(statusOf(screen, 'authenticated')).toBe(tLoose('common.error'));
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-retry')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-details')).toHaveLength(1);
    });

    // U10: a failure Retry cannot fix (offline runtime install, unhealthy runtime) must not trap the
    // user behind the full-screen gate: "Use another Home" stays available when setup is blocked.
    it('keeps "Use another Home" available when the gate is blocked', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface
            snapshot={{ ...snapshot, phase: 'blocked', action: 'retry', detail: {
                code: 'runtime_unhealthy', message: 'runtime unhealthy', retryable: true,
            } }}
            onRetry={() => {}}
            onUseAnotherHome={() => {}}
        />);
        expect(screen.findByTestId('personal-home-bootstrap-retry')).not.toBeNull();
        expect(screen.findByTestId('personal-home-use-another')).not.toBeNull();
    });

    // R10 D4: one question, two answers, no failure framing and no competing escape.
    it('asks a signed-in user to keep their Home or set up a Personal Home', async () => {
        const screen = await renderScreen(<PersonalHomeSetupSurface
            snapshot={{ ...snapshot, phase: 'blocked', action: 'choose-signed-in-home', signedInHomeLabel: 'Happier Cloud', detail: {
                code: 'signed_in_other_home', message: 'signed in elsewhere', retryable: false,
            } }}
            onKeepSignedInHome={() => {}}
            onCreatePersonalHome={() => {}}
            onUseAnotherHome={() => {}}
        />);
        expect(screen.findByTestId('personal-home-keep-signed-in-home')).not.toBeNull();
        expect(screen.findByTestId('personal-home-create-personal-home')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Happier Cloud');
        expect(screen.findByTestId('personal-home-bootstrap-failure')).toBeNull();
        expect(screen.findByTestId('personal-home-use-another')).toBeNull();
    });

    it('discloses sanitized failure details without an active task or external callback', async () => {
        const failed: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: {
                code: 'credential_write_failed',
                message: 'Authorization: Bearer top-secret-token; seed=abcdef0123456789abcdef0123456789',
                retryable: true,
            },
        };
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={failed} onRetry={() => {}} />);

        expect(screen.findByTestId('personal-home-bootstrap-details')).not.toBeNull();
        await screen.pressByTestIdAsync('personal-home-bootstrap-details');
        expect(screen.findByTestId('personal-home-bootstrap-details-panel')).not.toBeNull();
        expect(screen.findAllHostsByTestId('personal-home-diagnostic-code')).toHaveLength(1);
        expect(screen.root.findAll((node) => typeof node.props.children === 'string' && node.props.children.includes('top-secret-token'))).toHaveLength(0);
        expect(screen.root.findAll((node) => typeof node.props.children === 'string' && node.props.children.includes('abcdef0123456789abcdef0123456789'))).toHaveLength(0);
    });

    it('exposes exactly one working details action for a failed active task', async () => {
        const failed: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: { code: 'auth', message: 'Technical detail shown only in diagnostics', retryable: true },
        };
        const screen = await renderScreen(
            <PersonalHomeSetupSurface
                snapshot={failed}
                activeTask={{
                    status: 'running',
                    taskId: 'personal-home-test',
                    currentStepId: null,
                    latestMessage: null,
                    awaitingInput: false,
                    cancelRequested: false,
                    events: [],
                    result: null,
                }}
                onRetry={() => {}}
            />,
        );

        expect(screen.findAllHostsByTestId('personal-home-bootstrap-details')).toHaveLength(1);
        await screen.pressByTestIdAsync('personal-home-bootstrap-details');
        expect(screen.findByTestId('personal-home-bootstrap-details-panel')).not.toBeNull();
        // The disclosure owns its toggle: opening it adds no second control and no "Collapse" link.
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-details')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain(tLoose('common.collapse'));
    });

    it('asks the existing-Home question as its own heading, with no progress ring, failure or Details', async () => {
        const needsChoice: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'choose-existing-runtime',
            detail: { code: 'existing_runtime', message: 'An existing local Home needs a choice before setup can continue.', retryable: false },
        };
        const screen = await renderScreen(
            <PersonalHomeSetupSurface
                snapshot={needsChoice}
                onUseExisting={() => {}}
                onUseAnotherHome={() => {}}
            />,
        );

        expect(screen.findByTestId('personal-home-existing-runtime-decision')).not.toBeNull();
        expect(screen.findByTestId('personal-home-use-existing-title')).not.toBeNull();
        expect(screen.findByTestId('personal-home-use-another-title')).not.toBeNull();
        expect(screen.findByTestId('personal-home-bootstrap-title')?.props.children).not.toBe(tLoose('personalHome.bootstrap.title'));
        expect(screen.findByTestId('personal-home-bootstrap-failure')).toBeNull();
        expect(screen.findByTestId('personal-home-bootstrap-progress')).toBeNull();
        expect(screen.findByTestId('personal-home-bootstrap-steps')).toBeNull();
        expect(screen.root.findAllByType(CapacityRing)).toHaveLength(0);
        expect(screen.findByTestId('personal-home-bootstrap-details')).toBeNull();
        expect(screen.getTextContent()).not.toContain('existing_runtime');
        expect(screen.getTextContent()).not.toContain('needs a choice before setup can continue');
    });

    it('turns a failed "Use this local Home" into one failure: its reason, Retry that runs the choice again, one Details', async () => {
        const onUseExisting = vi.fn();
        const failed: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'choose-existing-runtime',
            detail: { code: 'existing_runtime_operation_failed', message: 'Personal Home endpoint is not ready yet.', retryable: true },
        };
        const screen = await renderScreen(
            <PersonalHomeSetupSurface snapshot={failed} onUseExisting={onUseExisting} onUseAnotherHome={() => {}} onRetry={() => {}} />,
        );

        expect(screen.findByTestId('personal-home-existing-runtime-decision')).toBeNull();
        expect(screen.root.findAllByType(CapacityRing)).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('endpoint is not ready');
        await screen.pressByTestIdAsync('personal-home-bootstrap-retry');
        expect(onUseExisting).toHaveBeenCalledTimes(1);
        expect(screen.findAllHostsByTestId('personal-home-bootstrap-details')).toHaveLength(1);

        await screen.pressByTestIdAsync('personal-home-bootstrap-details');
        // Details leads with the runtime's own words, then the reason code, once each.
        const text = screen.getTextContent();
        expect(text.indexOf('Personal Home endpoint is not ready yet.')).toBeGreaterThanOrEqual(0);
        expect(text.indexOf('Personal Home endpoint is not ready yet.')).toBeLessThan(text.indexOf('existing_runtime_operation_failed'));
        expect(text.split('Personal Home endpoint is not ready yet.')).toHaveLength(2);
        expect(screen.findByTestId('personal-home-diagnostic-copy')).not.toBeNull();
    });

    it('does not repeat the on-screen sentence inside Details', async () => {
        const failed: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: { code: 'runtime_unhealthy', message: tLoose('personalHome.bootstrap.blocked.runtime_unhealthy') as string, retryable: true },
        };
        const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={failed} onRetry={() => {}} />);
        await screen.pressByTestIdAsync('personal-home-bootstrap-details');
        expect(screen.findByTestId('personal-home-diagnostic-message')).toBeNull();
        expect(screen.findAllHostsByTestId('personal-home-diagnostic-code')).toHaveLength(1);
    });

    it('renders exactly one mark, one title and one status sentence in every snapshot state', async () => {
        for (const state of everySnapshotState()) {
            const screen = await renderScreen(
                <PersonalHomeSetupSurface
                    snapshot={state}
                    onRetry={() => {}}
                    onUseExisting={() => {}}
                    onUseAnotherHome={() => {}}
                />,
            );

            // Only working and finished setup stand in the progress ring; a choice or a failure is read, not waited on.
            const showsProgress = state.phase !== 'blocked';
            expect(screen.findAllHostsByTestId('personal-home-bootstrap-mark')).toHaveLength(showsProgress ? 1 : 0);
            expect(screen.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityRole === 'header')).toHaveLength(1);
            expect(screen.findAllHostsByTestId('personal-home-bootstrap-phase')).toHaveLength(1);
        }
    });

    it('never announces or displays a percentage', async () => {
        for (const state of everySnapshotState()) {
            const screen = await renderScreen(
                <PersonalHomeSetupSurface snapshot={state} onRetry={() => {}} onUseExisting={() => {}} onUseAnotherHome={() => {}} />,
            );
            const announced = screen.root.findAll((node) => typeof node.type === 'string').flatMap((node) => [
                typeof node.props.children === 'string' ? node.props.children : null,
                typeof node.props.accessibilityLabel === 'string' ? node.props.accessibilityLabel : null,
                typeof node.props.accessibilityHint === 'string' ? node.props.accessibilityHint : null,
                typeof node.props.accessibilityValue?.text === 'string' ? node.props.accessibilityValue.text : null,
            ]).filter((value): value is string => value !== null);

            expect(announced.length).toBeGreaterThan(0);
            expect(announced.filter((value) => /%|percent/i.test(value))).toEqual([]);
        }
    });

    it.each([false, true])('uses the Home backdrop material with reduced transparency %s', async (reduced) => {
        vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) });
        try {
            const screen = await renderScreen(<PersonalHomeSetupSurface snapshot={snapshot} />);
            const root = screen.findAllHostsByTestId('personal-home-setup-surface')[0];
            // The glass paints its material on its own layer beneath the content (the shell is transparent).
            const layer = root?.findAll((node) => node.props.dataSet?.happyGlassBackdrop === 'true')[0];
            const material = flattenStyle(layer?.props.style);
            if (reduced) {
                expect(material.backdropFilter).toBeUndefined();
                const variables = {
                    ...resolveGlassPresentationVariables({}, { reduceTransparency: true }),
                    ...readBrowserMaterialVariables(layer!),
                };
                const paint = resolveBrowserMaterialPaint(String(material.backgroundColor), variables);
                expect(Color(paint).alpha()).toBe(1);
            } else {
                expect(material.backdropFilter).toMatch(/^blur\(/);
            }
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it('names the erased Home distinctly and never promotes raw diagnostic text to primary copy', async () => {
        const erased: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: {
                code: 'personal_home_erased',
                message: 'Your Personal Home was erased. Try again to create a new one.',
                retryable: true,
            },
        };
        const erasedScreen = await renderScreen(<PersonalHomeSetupSurface snapshot={erased} onRetry={() => {}} />);
        const erasedText = erasedScreen.getTextContent();
        expect(erasedText).toContain(tLoose('personalHome.bootstrap.setupState.erasedTitle'));
        expect(erasedText).toContain(tLoose('personalHome.bootstrap.blockedBody.personal_home_erased'));
        // The generic body promises the user's completed setup work is safe, which is
        // false once the Home's data was deleted.
        expect(erasedText).not.toContain(tLoose('personalHome.bootstrap.failureBody'));

        const unmapped: PersonalHomeBootstrapSnapshot = {
            ...snapshot,
            phase: 'blocked',
            action: 'retry',
            detail: { code: 'credential_write_failed', message: 'seed=abcdef0123456789abcdef0123456789', retryable: true },
        };
        const unmappedScreen = await renderScreen(<PersonalHomeSetupSurface snapshot={unmapped} onRetry={() => {}} />);
        const unmappedText = unmappedScreen.getTextContent();
        // No state-specific reason: the generic failure is said once, as the status.
        expect(unmappedText).toContain(tLoose('personalHome.bootstrap.failureBody'));
        expect(unmappedText).not.toContain('abcdef0123456789abcdef0123456789');
    });
});

function everySnapshotState(): readonly PersonalHomeBootstrapSnapshot[] {
    return [
        { ...snapshot, phase: 'checking' },
        { ...snapshot, phase: 'ensuring-home' },
        { ...snapshot, phase: 'preparing-computer', homeReady: true, shouldGateShell: false },
        { ...snapshot, phase: 'blocked', action: 'retry', detail: { message: 'Needs attention', retryable: true } },
        {
            ...snapshot,
            phase: 'blocked',
            action: 'choose-existing-runtime',
            detail: { code: 'existing_runtime', message: 'Existing runtime', retryable: false },
        },
        { ...snapshot, phase: 'ready', homeReady: true, daemonReady: true, daemonState: 'ready', shouldGateShell: false },
    ];
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return style.reduce<Record<string, unknown>>((merged, entry) => ({ ...merged, ...flattenStyle(entry) }), {});
    }
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}
