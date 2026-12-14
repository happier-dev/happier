import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { ONBOARDING_SHOWCASE_MANIFEST } from '@/onboarding/showcase/manifest';
import { clearShowcaseSeenVersion, setShowcaseSeenVersion } from '@/onboarding/showcase/storage';

import { getCurrentReleaseId } from './manifestRuntime';
import { clearLastSeenReleaseId, getLastSeenReleaseId, setLastSeenReleaseId } from './storage';

const authState = vi.hoisted(() => ({
    credentials: { token: 'token', secret: 'secret' } as unknown,
}));

const releaseNotesLauncherState = vi.hoisted(() => ({
    open: vi.fn(() => true),
}));

const setupIntentState = vi.hoisted(() => ({
    pending: null as null | { phase: 'awaiting_auth' | 'post_auth' | 'dismissed' },
}));

const modalState = vi.hoisted(() => ({
    activeCount: 0,
}));

vi.mock('expo-router', () => createExpoRouterMock().module);

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({
        credentials: authState.credentials,
        isAuthenticated: Boolean(authState.credentials),
    }),
}));

vi.mock('@/sync/domains/pending/pendingSetupIntent', () => ({
    getPendingSetupIntent: () => setupIntentState.pending,
}));

vi.mock('@/modal', () => ({
    useOptionalModal: () => ({
        state: {
            modals: Array.from({ length: modalState.activeCount }, (_, index) => ({ id: `modal-${index}` })),
        },
    }),
}));

vi.mock('./migration', () => ({
    runReleaseNotesMigrationSeeding: vi.fn(),
}));

vi.mock('./remoteManifest', () => ({
    revalidateRemoteManifest: vi.fn(async () => null),
}));

vi.mock('./useReleaseNotesLauncher', () => ({
    useReleaseNotesLauncher: () => ({
        open: releaseNotesLauncherState.open,
        preload: async () => true,
    }),
}));

describe('ReleaseNotesAutoShowMount', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW = 'app.ui.releaseNotes';
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = '';
        authState.credentials = { token: 'token', secret: 'secret' };
        setupIntentState.pending = null;
        modalState.activeCount = 0;
        setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
        releaseNotesLauncherState.open.mockClear();
        vi.useFakeTimers();
    });

    afterEach(() => {
        standardCleanup();
        vi.useRealTimers();
        process.env = { ...originalEnv };
    });

    it('opens release notes after auth/setup/onboarding gates are resolved', async () => {
        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        const commits = vi.fn();
        await renderScreen(
            <React.Profiler id="release-notes" onRender={commits}>
                <ReleaseNotesAutoShowMount />
            </React.Profiler>,
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(800);
        });

        expect(releaseNotesLauncherState.open).toHaveBeenCalledTimes(1);
        commits.mockClear();
        await act(async () => clearShowcaseSeenVersion());
        expect(commits).not.toHaveBeenCalled();
    });

    it('counts the installed release as seen on a device new to Happier', async () => {
        clearShowcaseSeenVersion();
        clearLastSeenReleaseId();
        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        await renderScreen(<ReleaseNotesAutoShowMount />);
        await vi.advanceTimersByTimeAsync(800);

        expect(releaseNotesLauncherState.open).not.toHaveBeenCalled();
        expect(getLastSeenReleaseId()).toBe(getCurrentReleaseId());
    });

    it('opens an unseen release on a used device whose tour was never taken', async () => {
        clearShowcaseSeenVersion();
        setLastSeenReleaseId('an-earlier-release');
        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        await renderScreen(<ReleaseNotesAutoShowMount />);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(800);
        });

        expect(releaseNotesLauncherState.open).toHaveBeenCalledTimes(1);
    });

    it('does not open while a setup intent still needs to resolve', async () => {
        setupIntentState.pending = { phase: 'post_auth' };

        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        await renderScreen(<ReleaseNotesAutoShowMount />);

        await vi.advanceTimersByTimeAsync(1000);

        expect(releaseNotesLauncherState.open).not.toHaveBeenCalled();
    });

    it('does not auto-open when the release-notes feature is denied', async () => {
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'app.ui.releaseNotes';

        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        await renderScreen(<ReleaseNotesAutoShowMount />);

        await vi.advanceTimersByTimeAsync(1000);

        expect(releaseNotesLauncherState.open).not.toHaveBeenCalled();
    });

    it('does not auto-open without an explicit release-notes story allow', async () => {
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW = '';

        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        await renderScreen(<ReleaseNotesAutoShowMount />);

        await vi.advanceTimersByTimeAsync(1000);

        expect(releaseNotesLauncherState.open).not.toHaveBeenCalled();
    });

    it('waits while another app modal owns the top-level flow', async () => {
        modalState.activeCount = 1;

        const { ReleaseNotesAutoShowMount } = await import('./ReleaseNotesAutoShowMount');
        const screen = await renderScreen(<ReleaseNotesAutoShowMount />);

        await vi.advanceTimersByTimeAsync(1000);

        expect(releaseNotesLauncherState.open).not.toHaveBeenCalled();

        modalState.activeCount = 0;
        await screen.update(<ReleaseNotesAutoShowMount />);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(800);
        });

        expect(releaseNotesLauncherState.open).toHaveBeenCalledTimes(1);
    });
});
