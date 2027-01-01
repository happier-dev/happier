import { describe, expect, it } from 'vitest';

import { deriveSessionAuthoringSnapshot } from '@/sync/domains/sessionAuthoring/deriveSessionAuthoringSnapshot';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { resolveSessionInputModes } from '@/sync/store/domains/resolveSessionInputModes';
import type { Session } from '@/sync/domains/state/storageTypes';

import { buildLiveSessionAuthoringContext } from './buildLiveSessionAuthoringContext';
import type { LiveSessionAuthoringContext } from './sessionAuthoringContext';
import { resolveSessionComposerStateFromAuthoringContext } from './resolveSessionComposerStateFromAuthoringContext';

const BASE_SNAPSHOT = {
    agentId: 'claude',
    permissionMode: 'acceptEdits',
    modelId: 'claude-sonnet-4-5',
    profileId: 'profile-snapshot',
    directory: '/repo/snapshot',
} as const;

const BASE_SESSION = {
    id: 'session-1',
    encryptionMode: 'e2ee',
    metadata: {
        displayName: 'Builder',
        host: 'qa-host',
        machineId: 'machine-1',
        path: '/repo/live',
        flavor: 'claude',
    },
    permissionMode: 'acceptEdits',
    permissionModeUpdatedAt: 1,
    modelMode: 'claude-sonnet-4-5',
    modelModeUpdatedAt: 1,
} as const;

describe('resolveSessionComposerStateFromAuthoringContext', () => {
    it('displays Automatic after opening an App-authored Gemini Session', () => {
        const session = createSessionFixture({
            ...BASE_SESSION,
            metadata: {
                ...BASE_SESSION.metadata,
                flavor: 'gemini',
                modelOverrideV1: { v: 1, updatedAt: 42, modelId: 'auto' },
            },
            modelMode: 'auto',
        });
        const modes = resolveSessionInputModes({ session, nowMs: 43 });
        expect(resolveSessionComposerStateFromAuthoringContext({
            kind: 'liveSession', session,
            snapshot: deriveSessionAuthoringSnapshot({ session }),
        }).modelMode).toBe('default');
        expect(modes.modelModeUpdatedAt).toBe(42);
    });

    it('displays Automatic using shared Agent presentation in a bounded Gemini composer', () => {
        const context = buildLiveSessionAuthoringContext({
            session: {
                ...BASE_SESSION,
                metadataLayoutVersion: 1,
                metadata: { v: 1, agentPresentation: { agentId: 'gemini' } } as unknown as Session['metadata'],
                ownerMetadataView: null,
                composerOptionsInput: { modelOverrideV1: { v: 1, updatedAt: 42, modelId: 'auto' } },
            },
        });
        expect(resolveSessionComposerStateFromAuthoringContext(context).modelMode).toBe('default');
    });

    it('uses the fallback agent when the live-session snapshot agent is blank', () => {
        const context: LiveSessionAuthoringContext = {
            kind: 'liveSession',
            session: BASE_SESSION as any,
            snapshot: {
                ...BASE_SNAPSHOT,
                agentId: '   ',
            } as any,
        };

        const state = resolveSessionComposerStateFromAuthoringContext(context, {
            fallbackAgentId: 'codex',
        });

        expect(state.agentId).toBe('codex');
        expect(state.machineName).toBe('Builder');
        expect(state.permissionMode).toBe('acceptEdits');
        expect(state.modelMode).toBe('claude-sonnet-4-5');
        expect(state.profileId).toBe('profile-snapshot');
        expect(state.currentPath).toBe('/repo/snapshot');
    });

    it('leaves the live-session agent unset when the snapshot agent is blank and there is no fallback', () => {
        const context: LiveSessionAuthoringContext = {
            kind: 'liveSession',
            session: BASE_SESSION as any,
            snapshot: {
                ...BASE_SNAPSHOT,
                agentId: '',
            } as any,
        };

        const state = resolveSessionComposerStateFromAuthoringContext(context);

        expect(state.agentId).toBeNull();
        expect(state.machineName).toBe('Builder');
        expect(state.permissionMode).toBe('acceptEdits');
        expect(state.modelMode).toBe('claude-sonnet-4-5');
        expect(state.profileId).toBe('profile-snapshot');
        expect(state.currentPath).toBe('/repo/snapshot');
    });

    it('reads the layout-v1 machine label only from the owner compatibility view', () => {
        const context: LiveSessionAuthoringContext = {
            kind: 'liveSession',
            session: {
                ...BASE_SESSION,
                metadataLayoutVersion: 1,
                metadata: {
                    v: 1,
                    summary: {
                        text: 'Shared title',
                        updatedAt: 1,
                    },
                },
                ownerMetadataView: {
                    displayName: 'Private builder',
                    host: 'private-host',
                    machineId: 'private-machine',
                },
            } as never,
            snapshot: BASE_SNAPSHOT as never,
        };

        expect(resolveSessionComposerStateFromAuthoringContext(context).machineName)
            .toBe('Private builder');
    });

    it('normalizes an Agent without a configured default model to the canonical default mode', () => {
        const context: LiveSessionAuthoringContext = {
            kind: 'liveSession',
            session: {
                ...BASE_SESSION,
                metadata: {
                    ...BASE_SESSION.metadata,
                    flavor: 'grok',
                },
            } as any,
            snapshot: {
                ...BASE_SNAPSHOT,
                agentId: 'grok',
                modelId: null,
            } as any,
        };

        expect(resolveSessionComposerStateFromAuthoringContext(context).modelMode).toBe('default');
    });

});
