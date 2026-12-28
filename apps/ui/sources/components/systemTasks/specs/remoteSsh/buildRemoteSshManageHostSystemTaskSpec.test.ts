import { describe, expect, it, vi } from 'vitest';
import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';

vi.mock('@/config', () => ({ config: { variant: 'production', identityVariant: 'alpha' } }));

import { buildRemoteSshManageHostSystemTaskSpec } from './buildRemoteSshManageHostSystemTaskSpec';

describe('buildRemoteSshManageHostSystemTaskSpec', () => {
    it('builds an alpha App relocation task with the alpha runtime and opaque destination facts', () => {
        const channel = resolvePreferredPublicReleaseRingLabelForCurrentApp();
        const spec = buildRemoteSshManageHostSystemTaskSpec({
            action: 'personalHome.relocate',
            channel,
            sshTarget: 'ops@destination.test',
            sshAuth: 'agent',
            relayRuntime: { channel, mode: 'user' },
            personalHomeRelocation: {
                operationId: 'relocation-1',
                destinationMachineId: 'managed-host-1',
                sourceDescriptorRevision: 7,
            },
        });

        expect(spec).toMatchObject({
            kind: 'remote.ssh.manageHost.v1',
            params: {
                action: 'personalHome.relocate',
                channel: 'alpha',
                relayRuntime: { channel: 'alpha', mode: 'user' },
                personalHomeRelocation: {
                    operationId: 'relocation-1',
                    destinationMachineId: 'managed-host-1',
                    sourceDescriptorRevision: 7,
                },
            },
        });
        expect(spec.params).not.toHaveProperty('destinationDataDir');
    });

    it('preserves the alpha channel in a relay status request', () => {
        const spec = buildRemoteSshManageHostSystemTaskSpec({
            action: 'relayRuntime.status',
            channel: 'alpha',
            sshTarget: 'ops@destination.test',
            sshAuth: 'agent',
            relayRuntime: { channel: 'alpha', mode: 'user' },
        });

        expect(spec).toMatchObject({ params: { channel: 'alpha', relayRuntime: { channel: 'alpha', mode: 'user' } } });
    });

    it('preserves the coordinator-selected recovery action without adding a second task kind', () => {
        const spec = buildRemoteSshManageHostSystemTaskSpec({
            action: 'personalHome.relocate',
            channel: 'preview',
            sshTarget: 'ops@destination.test',
            sshAuth: 'agent',
            relayRuntime: { channel: 'preview', mode: 'user' },
            personalHomeRelocation: {
                operationId: 'relocation-1',
                destinationMachineId: 'managed-host-1',
                sourceDescriptorRevision: 7,
                recoveryAction: 'finish_move',
            },
        });

        expect(spec).toMatchObject({
            kind: 'remote.ssh.manageHost.v1',
            params: {
                action: 'personalHome.relocate',
                personalHomeRelocation: {
                    operationId: 'relocation-1',
                    destinationMachineId: 'managed-host-1',
                    sourceDescriptorRevision: 7,
                    recoveryAction: 'finish_move',
                },
            },
        });
    });
});
