import { describe, expect, it } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

import { resolveNewSessionAgentSettingsRequirement, resolveNewSessionAttachmentsRequirement, resolveNewSessionCreateAdmission, resolveNewSessionCredentialDefaultsRequirement, resolveNewSessionInitialAccessRequirement, resolveNewSessionProjectFilesRequirement, resolveNewSessionTargetRequirement, readSealedCopySourceMode } from './newSessionCreateAdmission';

describe('resolveNewSessionCreateAdmission', () => {
    it('explains the first blocking requirement and advances the reason as it becomes ready', () => {
        const requirements = [
            { ready: false, reason: 'Select a machine' },
            { ready: false, reason: 'Sign in to the selected Agent' },
        ];
        expect(resolveNewSessionCreateAdmission(requirements)).toEqual({
            canCreate: false, disabledReason: 'Select a machine',
        });
        expect(resolveNewSessionCreateAdmission([
            { ...requirements[0], ready: true }, requirements[1],
        ])).toEqual({ canCreate: false, disabledReason: 'Sign in to the selected Agent' });
        expect(resolveNewSessionCreateAdmission(requirements.map(requirement => ({ ...requirement, ready: true })))).toEqual({
            canCreate: true, disabledReason: null,
        });
    });
});

describe('resolveNewSessionProjectFilesRequirement', () => {
    const reason = 'Choose your own computer or start without a copy.';
    const machine = (id: string, accountId?: string) => createMachineFixture({ id, ...(accountId
        ? { access: { custodian: { accountId, displayName: accountId }, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } } : {}) });
    const laptop = machine('laptop');
    const studio = machine('studio', 'owner');
    const restricted = { ...studio, accessClass: 'restricted' as const };
    const sealing = { ...laptop, operationProtocolCapabilities: {}, access: { custodian: { accountId: 'member', displayName: 'member' },
        role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } };
    const from = (source: string) => ({ target: { serverId: 'home', machineId: source }, directory: '/work/app' });
    const copyOnce = { kind: 'copy_once' as const };
    const refusal = { ready: false, reason, wrapText: true };
    const ready = { ready: true, reason: null };
    const copies = { ...ready, copiesToOwner: true };

    it.each([
        ['a member copies from their own computer to a shared one', 'member', studio, laptop, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, refusal],
        ['a member keeps the shared copy in sync with their own computer', 'member', studio, laptop,
            { projectFiles: { kind: 'sync' as const, mode: 'keep_synced' as const }, projectFilesSource: from('laptop') }, refusal],
        ['the owner copies between their computers', 'owner', studio, laptop, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, ready],
        ['a member copies between two of their own computers', 'member', machine('desktop', 'member'), laptop, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, ready],
        ['both computers belong to the same other person', 'member', studio, machine('rack', 'owner'), { projectFiles: copyOnce, projectFilesSource: from('rack') }, ready],
        ['a member starts in a folder of the shared computer', 'member', studio, studio, { projectFiles: copyOnce, projectFilesSource: from('studio') }, ready],
        ['the source computer is not in the list, so the start names who can read the files', 'member', studio, null, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, copies],
        ['the owner copies from a computer that is not in the list', 'owner', studio, null, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, ready],
        ['a member starts without a copy', 'member', studio, null, {}, ready],
        ['a member copies once to a shared computer that keeps guests apart', 'member', restricted, sealing, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, copies],
        ['a member copies once to a shared Full computer', 'member', { ...studio, accessClass: 'full' as const, operationProtocolCapabilities: {} }, sealing,
            { projectFiles: copyOnce, projectFilesSource: from('laptop') }, copies],
        ['a member copies once to a shared Full computer that still runs 0.2', 'member', { ...studio, accessClass: 'full' as const }, sealing,
            { projectFiles: copyOnce, projectFilesSource: from('laptop') }, refusal],
        ['an encrypted member copies once to a shared encrypted computer', 'member',
            { ...restricted, access: { ...restricted.access!, resourceMode: 'e2ee' as const } }, { ...sealing, access: { ...sealing.access, resourceMode: 'e2ee' as const } },
            { projectFiles: copyOnce, projectFilesSource: from('laptop') }, copies],
        ['an encrypted member copies once to a shared computer that is not encrypted', 'member', restricted,
            { ...sealing, access: { ...sealing.access, resourceMode: 'e2ee' as const } }, { projectFiles: copyOnce, projectFilesSource: from('laptop') }, refusal],
        ['a member keeps that copy in sync', 'member', restricted, sealing,
            { projectFiles: { kind: 'sync' as const, mode: 'keep_synced' as const }, projectFilesSource: from('laptop') }, refusal],
        ['a member copies there from a computer that still runs 0.2', 'member', restricted, { ...sealing, operationProtocolCapabilities: null },
            { projectFiles: copyOnce, projectFilesSource: from('laptop') }, refusal],
        ['a member chose no folder', 'member', studio, laptop, { projectFiles: { kind: 'none' as const }, projectFilesSource: from('laptop') }, ready],
    ])('%s', (_case, accountId, target, source, files, expected) => {
        expect(resolveNewSessionProjectFilesRequirement({ accountId, target, reason,
            sourceCustodianAccountId: source === null ? null : source.access?.custodian.accountId, sealedCopySourceMode: readSealedCopySourceMode(source),
            placement: { kind: 'machine', target: { serverId: 'home', machineId: target.id }, ...files } })).toEqual(expected);
    });
});

describe('resolveNewSessionCredentialDefaultsRequirement', () => {
    const reason = 'Credentials · Unavailable';
    it('stays quiet while the defaults are still arriving, and names them only once they really failed', () => {
        expect(resolveNewSessionCredentialDefaultsRequirement({ status: 'loading', unavailableReason: reason })).toEqual({ ready: false, reason: null });
        expect(resolveNewSessionCredentialDefaultsRequirement({ status: 'unavailable', unavailableReason: reason })).toEqual({ ready: false, reason });
        expect(resolveNewSessionCredentialDefaultsRequirement({ status: 'ready', unavailableReason: reason }).ready).toBe(true);
    });
});

describe('resolveNewSessionAgentSettingsRequirement', () => {
    const reason = 'Claude · Configuration · Unavailable';
    // A Bot template's setup read "Unavailable" while the Agent's settings were still loading (REAL-USER-PASS F5).
    it('stays quiet while the Agent settings load, and names them only once they settled without being ready', () => {
        expect(resolveNewSessionAgentSettingsRequirement({ readiness: { ready: false, settled: false, loading: true, error: null }, unavailableReason: reason }))
            .toEqual({ ready: false, reason: null });
        expect(resolveNewSessionAgentSettingsRequirement({ readiness: { ready: false, settled: true, loading: false, error: null }, unavailableReason: reason }))
            .toEqual({ ready: false, reason });
        expect(resolveNewSessionAgentSettingsRequirement({ readiness: { ready: false, settled: false, loading: false, error: 'failed' }, unavailableReason: reason }))
            .toEqual({ ready: false, reason });
        expect(resolveNewSessionAgentSettingsRequirement({ readiness: null, unavailableReason: reason }).ready).toBe(true);
        expect(resolveNewSessionAgentSettingsRequirement({ readiness: { ready: true, settled: true, loading: false, error: null }, unavailableReason: reason }).ready).toBe(true);
    });
});

describe('resolveNewSessionTargetRequirement', () => {
    const translate = (key: string) => key;

    // 58d AF1: with no machine on the Home yet, the "Run on…" chip is the ask; a status line would repeat it.
    it('blocks without a status line while the Home has no machine yet', () => {
        const requirement = resolveNewSessionTargetRequirement({ ready: false, hasTarget: false, hasMachine: false, needsFolder: true, translate });
        expect(requirement).toEqual({ ready: false, reason: null, asksForMachine: true });
        // Send asks which machine should join, unless something before it blocks.
        expect(resolveNewSessionCreateAdmission([requirement])).toEqual({ canCreate: false, disabledReason: null, asksForMachine: true });
        expect(resolveNewSessionCreateAdmission([{ ready: false, reason: 'Profile' }, requirement])).toEqual({ canCreate: false, disabledReason: 'Profile' });
    });

    it('asks for a machine once one exists (or while unknown) but none is chosen', () => {
        for (const hasMachine of [true, null]) {
            expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: false, hasMachine, needsFolder: true, translate }))
                .toEqual({ ready: false, reason: 'newSession.noMachineSelected' });
        }
    });

    it('names the review step when a managed default placed a preset that is not reviewed yet', () => {
        expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: false, hasMachine: true, needsFolder: true,
            placedPresetReason: 'Review Node 22 container to start the session', translate }))
            .toEqual({ ready: false, reason: 'Review Node 22 container to start the session' });
    });

    it('lets the folder chip speak for a missing folder, since it is still resolving, then reports the machine as unavailable', () => {
        expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: true, hasMachine: true, needsFolder: true, translate }))
            .toEqual({ ready: false, reason: null });
        // Nothing resolves a folder for a computer that is still to be made.
        expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: true, hasMachine: false, needsFolder: true, newComputer: true, translate }))
            .toEqual({ ready: false, reason: 'newSession.noPathSelected' });
        expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: true, hasMachine: true, needsFolder: false, translate }))
            .toEqual({ ready: false, reason: 'newSession.machineUnavailableStatus' });
        // The same words as the status line once the Home no longer names that computer.
        expect(resolveNewSessionTargetRequirement({ ready: false, hasTarget: true, hasMachine: true, needsFolder: false, machineMissing: true, translate }))
            .toEqual({ ready: false, reason: 'session.machineNoLongerAvailable' });
        expect(resolveNewSessionTargetRequirement({ ready: true, hasTarget: true, hasMachine: true, needsFolder: false, translate }).ready)
            .toBe(true);
    });
});

describe('resolveNewSessionInitialAccessRequirement', () => {
    const reasons = { loadingReason: 'Loading', unsupportedReason: 'Not supported' };
    const shared = { grants: [{ subject: { kind: 'account' as const, accountId: 'person' }, accessLevel: 'view' as const, canApprovePermissions: false }] };
    it('lets a private Session start while the Home is still asked whether it shares, and holds a shared one', () => {
        expect(resolveNewSessionInitialAccessRequirement({ access: undefined, availability: 'loading', ...reasons }).ready).toBe(true);
        expect(resolveNewSessionInitialAccessRequirement({ access: { grants: [] }, availability: 'loading', ...reasons }).ready).toBe(true);
        expect(resolveNewSessionInitialAccessRequirement({ access: shared, availability: 'loading', ...reasons })).toEqual({ ready: false, reason: 'Loading' });
        expect(resolveNewSessionInitialAccessRequirement({ access: shared, availability: 'unavailable', ...reasons })).toEqual({ ready: false, reason: 'Not supported' });
        expect(resolveNewSessionInitialAccessRequirement({ access: shared, availability: 'available', ...reasons }).ready).toBe(true);
    });
});

describe('resolveNewSessionAttachmentsRequirement', () => {
    const unavailableReason = (label: string) => `${label} · Unavailable`;
    // An Ask-seeded issue chip is waiting for the selected Machine's projection: Start must not read as ready
    // (it would refuse), and must not read as an error while the projection is still arriving.
    it('holds Start quietly while seeded attachments wait, and names the one the projection settled without', () => {
        expect(resolveNewSessionAttachmentsRequirement({ readiness: { status: 'loading' }, unavailableReason })).toEqual({ ready: false, reason: null });
        expect(resolveNewSessionAttachmentsRequirement({ readiness: { status: 'unavailable', label: 'Issue #42' }, unavailableReason }))
            .toEqual({ ready: false, reason: 'Issue #42 · Unavailable' });
        expect(resolveNewSessionAttachmentsRequirement({ readiness: { status: 'ready' }, unavailableReason })).toEqual({ ready: true, reason: null });
    });
});
