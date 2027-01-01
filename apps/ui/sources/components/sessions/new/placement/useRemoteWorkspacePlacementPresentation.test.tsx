import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ManagedProjectPlacementModel } from '@/components/sessions/new/hooks/screenModel/useNewSessionProjectFilesPlacement';

const spies = vi.hoisted(() => ({
    useManagedProvisionerPresentation: vi.fn((..._args: unknown[]) => ({
        title: 'Coder',
        markAt: () => null,
    })),
    usePluginAccountAvailabilityReader: vi.fn((..._args: unknown[]) => null),
    useServerScopedMachine: vi.fn((..._args: unknown[]) => null),
    useServerScopedMachineLabel: vi.fn<(serverId: string | null | undefined, machineId: string | null | undefined) => string | null>(() => null),
    machinesByServerId: {} as Readonly<Record<string, readonly ManagedMachineV1[]>>,
    workspaceRef: null as Readonly<{ label?: string; repositoryIdentity?: Readonly<{ repository?: string }> }> | null,
}));

vi.mock('@/components/settings/machines/managed/useManagedProvisionerPresentation', () => ({
    useManagedProvisionerPresentation: (...args: unknown[]) => spies.useManagedProvisionerPresentation(...args),
}));

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    usePluginAccountAvailabilityReader: (...args: unknown[]) => spies.usePluginAccountAvailabilityReader(...args),
}));

vi.mock('@/components/settings/machines/managed/useManagedMachineInventory', () => ({
    useManagedMachineInventory: () => ({
        machinesByServerId: spies.machinesByServerId,
    }),
}));

vi.mock('@/sync/store/hooks', () => ({
    useServerScopedMachine: (...args: unknown[]) => spies.useServerScopedMachine(...args),
    useServerScopedMachineLabel: (serverId: string | null | undefined, machineId: string | null | undefined) =>
        spies.useServerScopedMachineLabel(serverId, machineId),
}));

vi.mock('@/sync/domains/workspaces/projectAccountRows', () => ({
    useProjectAccountWorkspaceRef: () => spies.workspaceRef,
}));

const { useRemoteWorkspacePlacementPresentation } = await import('./useRemoteWorkspacePlacementPresentation');

function createManagedMachine(providerPluginId: string, providerLocalId: string, name: string): ManagedMachineV1 {
    return ManagedMachineV1Schema.parse({
        id: 'managed-ws-1',
        homeId: 'home-1',
        custodianAccountId: 'owner',
        controller: { machineId: 'controller-1', installationId: 'install-1' },
        enrolledMachineId: 'enrolled-1',
        launch: {
            provider: { pluginId: providerPluginId, localId: providerLocalId },
            schemaVersion: 1,
            name,
            choices: {},
        },
        allocation: 'bound',
        creationState: 'active',
        resource: {
            contributionRef: { pluginId: providerPluginId, localId: providerLocalId },
            schemaVersion: 1,
            value: {},
        },
        desired: 'start',
        desiredWhen: 'now',
        intentRevision: 1,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
    });
}

function createPlacement(): ManagedProjectPlacementModel {
    return {
        workspace: {
            v: 2,
            kind: 'managed',
            serverId: 'server-1',
            workspaceId: 'ws-1',
            managedId: 'managed-ws-1',
            rootPath: '/home/coder/qa-rws-repo',
            controller: { machineId: 'controller-1', installationId: 'install-1' },
        },
        selected: 'in_place',
        agent: 'workspace',
        controllerAgent: 'unknown',
        copyOptionId: null,
        projectFiles: undefined,
        select: vi.fn(),
        selectCopyOption: vi.fn(),
        selectOnMachine: vi.fn(),
        selectAgent: vi.fn(),
    };
}

describe('useRemoteWorkspacePlacementPresentation', () => {
    beforeEach(() => {
        spies.useManagedProvisionerPresentation.mockClear();
        spies.usePluginAccountAvailabilityReader.mockClear();
        spies.useServerScopedMachine.mockClear();
        spies.useServerScopedMachineLabel.mockReset().mockReturnValue(null);
        spies.machinesByServerId = {};
        spies.workspaceRef = null;
    });

    it('invokes zero provisioner, availability, or whole-machine subscriptions for ordinary New Session and stays referentially stable', async () => {
        const hook = await renderHook(
            (props: Readonly<{ placement?: ManagedProjectPlacementModel; controller?: string | null }>) =>
                useRemoteWorkspacePlacementPresentation(props.placement, props.controller),
            { initialProps: { placement: undefined, controller: 'MacBook Pro' } },
        );
        try {
            const first = hook.getCurrent();
            expect(first).toEqual({ chipLabel: null, outcome: null, popover: null });
            expect(spies.useManagedProvisionerPresentation).not.toHaveBeenCalled();
            expect(spies.usePluginAccountAvailabilityReader).not.toHaveBeenCalled();
            expect(spies.useServerScopedMachine).not.toHaveBeenCalled();

            await hook.rerender({ placement: undefined, controller: 'MacBook Pro' });
            expect(hook.getCurrent()).toBe(first);
            expect(spies.useManagedProvisionerPresentation).not.toHaveBeenCalled();
            expect(spies.usePluginAccountAvailabilityReader).not.toHaveBeenCalled();
            expect(spies.useServerScopedMachine).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
            await standardCleanup();
        }
    });

    it('uses useServerScopedMachineLabel without provisioner hooks and stays referentially stable across re-renders with unchanged inputs', async () => {
        spies.machinesByServerId = {
            'server-1': [createManagedMachine('happier.machine.coder', 'coder', 'qa-rws-workspace')],
        };
        spies.useServerScopedMachineLabel.mockReturnValue('qa-rws-workspace');
        spies.workspaceRef = { label: 'qa-rws-repo', repositoryIdentity: { repository: 'acme/api' } };

        const placement = createPlacement();
        const hook = await renderHook(
            (props: Readonly<{ placement: ManagedProjectPlacementModel; controller: string }>) =>
                useRemoteWorkspacePlacementPresentation(props.placement, props.controller),
            { initialProps: { placement, controller: 'NODE3-5-36-33' } },
        );
        try {
            const first = hook.getCurrent();
            expect(spies.useManagedProvisionerPresentation).not.toHaveBeenCalled();
            expect(spies.useServerScopedMachine).not.toHaveBeenCalled();
            expect(spies.useServerScopedMachineLabel).toHaveBeenCalledWith('server-1', 'enrolled-1');
            expect(first.chipLabel).toBe('qa-rws-workspace');
            expect(first.outcome).toMatchObject({
                workspaceName: 'qa-rws-workspace',
                controllerName: 'NODE3-5-36-33',
                providerTitle: 'Coder',
                providerPluginId: 'happier.machine.coder',
                isSsh: false,
                providerGlyph: 'terminal',
            });
            expect(first.popover).toMatchObject({
                workspaceName: 'qa-rws-workspace',
                projectName: 'qa-rws-repo',
                controllerName: 'NODE3-5-36-33',
                providerTitle: 'Coder',
                providerPluginId: 'happier.machine.coder',
                isSsh: false,
                providerGlyph: 'terminal',
            });

            await hook.rerender({ placement, controller: 'NODE3-5-36-33' });
            expect(hook.getCurrent()).toBe(first);
            expect(hook.getCurrent().outcome).toBe(first.outcome);
            expect(hook.getCurrent().popover).toBe(first.popover);
        } finally {
            await hook.unmount();
            await standardCleanup();
        }
    });

    it('marks SSH workspaces with isSsh=true and no provider title', async () => {
        spies.machinesByServerId = {
            'server-1': [createManagedMachine('happier.machine.ssh', 'ssh', 'gpu-box')],
        };
        const placement = createPlacement();
        const hook = await renderHook(
            () => useRemoteWorkspacePlacementPresentation(placement, 'NODE3-5-36-33'),
        );
        try {
            expect(hook.getCurrent().outcome).toMatchObject({
                workspaceName: 'gpu-box',
                providerTitle: null,
                providerPluginId: 'happier.machine.ssh',
                isSsh: true,
                providerGlyph: 'hard-drives',
            });
            expect(hook.getCurrent().popover).toMatchObject({
                workspaceName: 'gpu-box',
                providerTitle: null,
                providerPluginId: 'happier.machine.ssh',
                isSsh: true,
                providerGlyph: 'hard-drives',
            });
        } finally {
            await hook.unmount();
            await standardCleanup();
        }
    });
});
