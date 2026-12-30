import { createGitScmCapabilities } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';
import { resolveDefaultDiffModeForFile } from '@/scm/diff/defaultMode';

const gitSnapshot = {
    repo: { backendId: 'git' },
    capabilities: { writeInclude: true, writeExclude: true },
} as any;

const saplingSnapshot = {
    repo: { backendId: 'sapling' },
    capabilities: { writeInclude: false, writeExclude: false },
} as any;

describe('resolveDefaultDiffModeForFile', () => {
    it('applies the Combined preference only on snapshots that support it', () => {
        const mixedDeltas = { hasIncludedDelta: true, hasPendingDelta: true };
        expect(resolveDefaultDiffModeForFile({
            ...mixedDeltas,
            snapshot: { ...gitSnapshot, capabilities: createGitScmCapabilities() },
            backendOverrides: { git: 'both' },
        })).toBe('both');
        expect(resolveDefaultDiffModeForFile({
            ...mixedDeltas,
            snapshot: gitSnapshot,
            backendOverrides: { git: 'both' },
        })).toBe('pending');
        expect(resolveDefaultDiffModeForFile({
            snapshot: saplingSnapshot,
            hasIncludedDelta: false,
            hasPendingDelta: true,
            backendOverrides: { sapling: 'both' },
        })).toBe('pending');
    });
    it('uses backend override when both included and pending deltas exist', () => {
        const mode = resolveDefaultDiffModeForFile({
            snapshot: gitSnapshot,
            backendOverrides: { git: 'included' },
            hasIncludedDelta: true,
            hasPendingDelta: true,
        });
        expect(mode).toBe('included');
    });

    it('keeps a legacy built-in override after snapshots adopt the qualified backend id', () => {
        const mode = resolveDefaultDiffModeForFile({
            snapshot: {
                ...gitSnapshot,
                repo: { backendId: 'happier.scm.backend.git/git' },
            },
            backendOverrides: { git: 'included' },
            hasIncludedDelta: true,
            hasPendingDelta: true,
        });

        expect(mode).toBe('included');
    });

    it('falls back to pending when only pending delta exists', () => {
        const mode = resolveDefaultDiffModeForFile({
            snapshot: gitSnapshot,
            backendOverrides: { git: 'included' },
            hasIncludedDelta: false,
            hasPendingDelta: true,
        });
        expect(mode).toBe('pending');
    });

    it('uses the sapling default when neither an override nor a delta selects a mode', () => {
        // Both areas are available, so only the plugin default (not the first available area) yields pending.
        const mode = resolveDefaultDiffModeForFile({
            snapshot: { ...saplingSnapshot, capabilities: { ...saplingSnapshot.capabilities, supportedDiffAreas: ['included', 'pending'] } },
            backendOverrides: {},
            hasIncludedDelta: false,
            hasPendingDelta: false,
        });
        expect(mode).toBe('pending');
    });
});
