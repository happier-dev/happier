import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { retainAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { describe, expect, it } from 'vitest';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { createSessionDataKeyFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { Metadata } from '@happier-dev/session-core/state';
import type { Session } from '@/sync/domains/state/storageTypes';

import { moveSessionByRecap } from './moveSessionByRecap';

const OWN = 'machine-own';
const BENS = 'machine-ben';
type MoveInput = Parameters<typeof moveSessionByRecap>[0];

/** One Session behind the ports: what a step wrote is what the next one reads. */
function sessionWorld(metadata: Record<string, unknown> = {}, facts: Partial<Session> = {}) {
    let stored = { flavor: 'claude', path: '/home/ada/app', host: 'own', homeDir: '/home/ada', machineId: OWN, permissionMode: 'default', ...metadata } as unknown as Metadata;
    let active = true;
    let seq = 7;
    const steps: string[] = [];
    const started: Parameters<MoveInput['startThere']>[] = [];
    const resumed: Parameters<MoveInput['resumeHere']>[] = [];
    const read = () => {
        const owner = createSessionOwnerMetadataV1({ metadata: stored });
        if (!owner.ok) throw new Error(owner.unsupportedFields.join(', '));
        const { ownerMetadata } = owner;
        return createSessionFixture({ id: 'session-1', encryptionMode: 'e2ee', seq, active, metadata: stored,
            [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata, ownerMetadataEnvelope: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata) }, ...facts });
    };
    const move = async (targetMachineId: string, overrides: Partial<MoveInput> = {}) => await moveSessionByRecap({
        targetMachineId, serverId: 'home', requestId: 'request-1', settings: { sessionReplayMaxSeedChars: 9000 },
        readForeignMachineRole: id => id === BENS ? 'manage' : undefined,
        isForeignMachineRestricted: () => false,
        opened: { session: read(), machineId: stored.machineId ?? null },
        readSession: async () => ({ session: read() }),
        readDataKey: async () => createSessionDataKeyFixture(),
        checkFolder: async () => null,
        checkAgent: async () => null,
        stop: async () => { steps.push('stop'); active = false; return null; },
        updateMetadata: async update => { steps.push('write'); stored = update(stored); },
        startThere: async (...args) => {
            const refused = 'movesSession' in args[1] ? await args[1].movesSession.leave() : null;
            if (refused !== null && typeof refused !== 'number') return refused;
            steps.push('start'); started.push(args); return { ok: true, sessionId: 'movesSession' in args[1] ? 'session-1' : 'copy-1' };
        },
        resumeHere: async (...args) => { steps.push('resume'); resumed.push(args); return null; },
        ...overrides,
    });
    return { move, steps, started, resumed, read, metadata: () => stored, write: (next: Metadata) => { stored = next; },
        advanceTranscript: (nextSeq: number) => { seq = nextSeq; } };
}

describe('moveSessionByRecap', () => {
    it('starts a Session that never chose a permission mode with the default one', async () => {
        const world = sessionWorld({ permissionMode: undefined });
        expect(await world.move(BENS, { targetPath: '/home/ben/app' })).toMatchObject({ ok: true });
        expect(world.started[0]?.[0].start).toMatchObject({ permissionMode: 'default', configuration: { permissionIntent: { value: 'default' } } });
    });

    it('starts the stopped Session on the other computer as it was, and brings it back to where its Agent stopped', async () => {
        const world = sessionWorld({ allowedTools: ['Read'], workspaceWrites: 'deny', approvalProfileId: 'careful', permissionMode: 'plan' });
        expect(await world.move(BENS, { targetPath: '/home/ben/app' })).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });

        expect(world.steps).toEqual(['stop', 'write', 'start', 'write']);
        const [[moved, session]] = world.started;
        expect(moved).toMatchObject({ context: { workspaceWrites: 'deny' }, start: { executionTarget: { machineId: BENS },
            directory: { kind: 'path', path: '/home/ben/app' }, allowedTools: ['Read'], approvalProfileId: 'careful', permissionMode: 'plan', transcriptStorage: 'persisted' } });
        expect(session).toMatchObject({ movesSession: { sessionId: 'session-1', dataKey: createSessionDataKeyFixture(), recap: { maxSeedChars: 9000 } } });
        expect(world.metadata()).toMatchObject({ machineId: BENS, path: '/home/ben/app', host: '', homeDir: '',
            moveRecapV1: { machineId: OWN, path: '/home/ada/app', seenSeq: 7 } });

        expect(await world.move(OWN, { targetPath: '/home/ada/app' })).toMatchObject({ ok: true });
        expect(world.resumed[0]?.[1]).toEqual({ machineId: OWN, basePath: '/home/ada/app' });
        expect(world.metadata()).toMatchObject({ machineId: OWN, moveRecapV1: { machineId: OWN, path: '/home/ada/app', seenSeq: 7 } });
    });

    it.each([
        { operation: 'Full access Replay fork', restricted: false, copy: true },
        { operation: 'Restricted Replay fork', restricted: true, copy: true },
        { operation: 'Move between shared computers', restricted: true, copy: false },
    ])('carries the requester’s birth Preset into $operation', async ({ restricted, copy }) => {
        const profileId = 'ada-work-preset';
        const start = { directory: { kind: 'path', path: '/home/ada/app' } as const, profileId };
        const world = sessionWorld(buildScopedSessionBirthMetadata(BENS, start));
        const destination = copy ? BENS : 'machine-other';
        expect(await world.move(destination, {
            readForeignMachineRole: () => 'manage',
            isForeignMachineRestricted: () => restricted,
            targetPath: '/project',
            ...(copy ? { copy: { upToSeqInclusive: 4, firstPrompt: false } } : {}),
        })).toMatchObject({ ok: true });
        expect(world.started[0]?.[0].start).toMatchObject({
            profileId, executionTarget: { machineId: destination },
        });
    });

    it('passes the retained Team choice of the selected Pool Agent to another borrowed Machine', async () => {
        const codex = { v: 1, agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, decisions: { fixture: {
            value: 'disabled', decision: { status: 'available', source: 'team', lock: { organization: 'Team' }, groupConflict: false },
        } } } as const;
        const claude = { v: 1, agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, decisions: { fixture: {
            value: 'enabled', decision: { status: 'available', source: 'member', lock: null, groupConflict: false },
        } } } as const;
        const world = sessionWorld({ machineId: BENS, flavor: 'codex',
            work: { sessionStartSettingsV1: retainAgentAccountStartSettingsV1(undefined, [claude, codex]) } });
        const destination = 'machine-other';
        expect(await world.move(destination, {
            readForeignMachineRole: () => 'manage', targetPath: '/project',
        })).toMatchObject({ ok: true });
        expect(world.started[0]?.[1]).toMatchObject({ movesSession: { agentAccountSettings: codex } });
    });

    it.each(['hosted', 'machine_only'] as const)('handles a %s Session after the source withdraws access', async currentStorageState => {
        const storage = getStorage();
        const previous = storage.getState();
        try {
            storage.setState({
                machineListByServerId: { home: [createMachineFixture({ id: OWN })] },
                machineListStatusByServerId: { home: 'idle' },
            });
            const world = sessionWorld({ machineId: BENS, flavor: 'opencode' }, {
                active: false, currentStorageState, lifecycleStateReason: 'machine_access_withdrawn',
            });
            const result = await world.move(OWN, { readForeignMachineRole: () => undefined, targetPath: '/home/ada/other' });

            if (currentStorageState === 'machine_only') {
                expect(result).toBeNull();
                expect(world.steps).toEqual([]);
            } else {
                expect(result).toMatchObject({ ok: true, result: { status: { status: 'completed' } } });
                expect(world.steps).toEqual(['write', 'resume']);
                expect(world.resumed[0]?.[0]).toMatchObject({ id: 'session-1' });
                expect(world.metadata()).toMatchObject({ machineId: OWN, moveRecapV1: { machineId: OWN, path: '/home/ada/other' } });
            }
        } finally {
            storage.setState(previous, true);
        }
    });

    it.each([false, true])('places a managed directory on its destination (runner already published: %s)', async published => {
        const world = sessionWorld({ sessionDirectoryV1: { v: 1, kind: 'managed' } });
        const destinationPath = '/home/ben/managed-session';
        expect(await world.move(BENS, {
            startThere: async (start, from) => {
                expect(start.start.directory).toEqual({ kind: 'managed' });
                if (!('movesSession' in from)) throw new Error('Expected to move the existing Session');
                expect(await from.movesSession.leave()).toBe(7);
                if (published) world.write({ ...world.metadata(), machineId: BENS, path: destinationPath });
                return { ok: true, sessionId: 'session-1' };
            },
        })).toMatchObject({ ok: true });
        expect(world.metadata()).toMatchObject({ machineId: BENS, path: published ? destinationPath : '',
            moveRecapV1: { machineId: OWN, path: '/home/ada/app', seenSeq: 7 } });
        expect(await world.move(OWN)).toMatchObject({ ok: true });
        expect(world.resumed[0]?.[1]).toEqual({ machineId: OWN, basePath: '/home/ada/app' });
        expect(world.metadata()).toMatchObject({ machineId: OWN, path: '/home/ada/app' });
    });

    it('writes on the moved Session which secrets its start sent, and nothing for a start that was refused', async () => {
        const secrets = { machineId: BENS, installationId: 'installation-ben', resourceIds: ['tool-key'] };
        for (const accepted of [true, false, 'without secrets'] as const) {
            const written: unknown[] = [];
            const world = sessionWorld();
            await world.move(BENS, { updateMetadata: async (_update, sentSecrets) => { written.push(sentSecrets); },
                startThere: async (_moved, from) => {
                    if (!('movesSession' in from)) throw new Error('Expected a move');
                    await from.movesSession.leave();
                    if (accepted === true) from.movesSession.onSecretsSent?.(secrets);
                    return accepted ? { ok: true, sessionId: 'session-1' } : { ok: false, errorCode: 'cancelled', error: 'cancelled' };
                } });
            expect(written).toEqual(accepted ? [undefined, accepted === true ? secrets : null] : [undefined]);
        }
    });

    it('comes back to a folder or computer the Agent never worked in with a recap of everything', async () => {
        const world = sessionWorld({ machineId: BENS, path: '/home/ben/app', moveRecapV1: { v: 1, machineId: OWN, path: '/home/ada/app', seenSeq: 7 } });
        await world.move(OWN, { targetPath: '/home/ada/other', updateMetadata: async (update, sentSecrets) => {
            const next = update(world.metadata());
            expect(next.machineId).toBe(OWN);
            expect(sentSecrets).toBeNull();
            world.write(next);
        } });
        expect(world.metadata().moveRecapV1).toEqual({ v: 1, machineId: OWN, path: '/home/ada/other' });
    });

    it('keeps the names the new computer already wrote about itself', async () => {
        const world = sessionWorld();
        await world.move(BENS, { targetPath: '/home/ben/app', updateMetadata: async update => {
            world.write(world.steps.includes('start') ? { ...world.metadata(), host: 'ben', homeDir: '/home/ben' } : world.metadata());
            world.write(update(world.metadata()));
        } });
        expect(world.metadata()).toMatchObject({ machineId: BENS, host: 'ben', homeDir: '/home/ben' });
    });

    it('offers source recovery after a destination refuses the launch after the source stops', async () => {
        const world = sessionWorld();
        const refused = { ok: false as const, errorCode: 'spawn_failed', error: 'Launch failed', details: { errorDetail: 'runner_launch_failed' } };
        expect(await world.move(BENS, { startThere: async (_moved, from) => { if ('movesSession' in from) await from.movesSession.leave(); return refused; } })).toEqual({
            ...refused,
            details: { ...refused.details, handoffRecovery: { kind: 'session_handoff_source_stopped' } },
        });
        expect(world.metadata()).toMatchObject({ machineId: OWN, path: '/home/ada/app', moveRecapV1: { machineId: OWN, seenSeq: 7 } });
    });

    it.each([
        { ok: false as const, errorCode: 'spawn_failed', error: 'Launch failed' },
        { ok: false as const, errorCode: SPAWN_SESSION_ERROR_CODES.CANCELLED, error: 'Cancelled before launch', effectAttempted: false },
    ])('restores the original placement when its own computer definitively refuses the launch ($errorCode)', async refused => {
        const world = sessionWorld({ machineId: BENS, path: '/home/ben/app' });
        expect(await world.move(OWN, { targetPath: '/target', resumeHere: async () => refused })).toEqual({
            ...refused,
            details: { handoffRecovery: { kind: 'session_handoff_source_stopped' } },
        });
        expect(world.metadata()).toMatchObject({ machineId: BENS, path: '/home/ben/app' });
    });

    it.each([
        SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        MACHINE_RPC_TIMEOUT_ERROR_CODE,
        SPAWN_SESSION_ERROR_CODES.CANCELLED,
    ])('keeps target placement when the resumed Session reports %s without a definite refusal', async errorCode => {
        const world = sessionWorld({ machineId: BENS, path: '/home/ben/app' });
        const unsettled = { ok: false as const, errorCode, error: 'Launch was not confirmed' };
        expect(await world.move(OWN, { targetPath: '/target', resumeHere: async (_session, target) => {
            expect(target).toEqual({ machineId: OWN, basePath: '/target' });
            return unsettled;
        } })).toEqual(unsettled);
        expect(world.metadata()).toMatchObject({ machineId: OWN, path: '/target' });
        expect(world.steps).toEqual(['stop', 'write']);
    });

    it.each([[OWN, BENS], [BENS, OWN]])('keeps the original Session running when the destination %s → %s has no Agent', async (source, target) => {
        const world = sessionWorld({ machineId: source });
        const refused = { ok: false as const, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING, error: 'Agent is missing' };
        expect(await world.move(target, {
            checkAgent: async (machineId, agentTarget) => {
                expect(machineId).toBe(target);
                expect(agentTarget.identity.localId).toBe('claude');
                return refused;
            },
        })).toEqual(refused);
        expect(world.steps).toEqual([]);
        expect(world.metadata().machineId).toBe(source);
    });

    it.each([[OWN, BENS], [BENS, OWN]])('resumes the original Session after a late missing-Agent refusal %s → %s', async (source, target) => {
        const world = sessionWorld({ machineId: source });
        const refused = { ok: false as const, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING, error: 'Agent is missing' };
        const resumed: string[] = [];
        expect(await world.move(target, {
            targetPath: '/target',
            startThere: async (_moved, from) => {
                if (!('movesSession' in from)) throw new Error('Expected a move');
                const left = await from.movesSession.leave();
                return typeof left === 'number' ? refused : left;
            },
            resumeHere: async (session, target) => {
                if (target.machineId !== source) return refused;
                expect(session.metadata?.machineId).toBe(source);
                resumed.push(target.basePath);
                return null;
            },
        })).toEqual(refused);
        expect(resumed).toEqual(['/home/ada/app']);
        expect(world.metadata()).toMatchObject({ machineId: source, path: '/home/ada/app', host: 'own', homeDir: '/home/ada' });
    });

    it('keeps running when the start is refused before it would leave, or the folder is missing there', async () => {
        const world = sessionWorld();
        const refused = { ok: false as const, errorCode: 'cancelled', error: 'cancelled' };
        expect(await world.move(BENS, { startThere: async () => refused })).toEqual(refused);
        for (const target of [BENS, 'machine-other']) {
            expect(await world.move(target, { readForeignMachineRole: () => 'manage', checkFolder: async () => refused })).toEqual(refused);
        }
        expect(world.steps).toEqual([]);
    });

    it('returns over the retained link with the own computer in charge and resumes only after file finalization', async () => {
        const world = sessionWorld({ machineId: BENS, path: '/home/ben/app' });
        const result = await world.move(OWN, {
            targetPath: '/home/ada/app',
            workspaceAction: { kind: 'relationship', relationshipId: 'original-link', flushBeforeCommit: true },
            runWorkspaceHandoff: async (source, receive, routeToTarget) => {
                expect(source).toBe(BENS);
                expect(routeToTarget).toBe(true);
                world.steps.push('prepare');
                const authorization = {} as Parameters<typeof receive>[1];
                expect(await receive({ phase: 'leave' }, authorization)).toEqual({ ok: true });
                world.steps.push('finalize');
                expect(await receive({ phase: 'start', handoffId: 'return', targetPath: '/home/ada/app' }, authorization)).toEqual({ ok: true });
                return { ok: true, result: { handoffId: 'return', workspace: { kind: 'relationship', relationshipId: 'original-link', created: false },
                    status: { handoffId: 'return', status: 'completed', phase: 'finalizing', recoveryActions: [] } } };
            },
        });
        expect(result).toMatchObject({ ok: true, result: { workspace: { relationshipId: 'original-link' } } });
        expect(world.resumed[0]?.[0].id).toBe('session-1');
        expect(world.steps).toEqual(['prepare', 'stop', 'finalize', 'write', 'resume']);
    });

    it.each(['metadata write', 'Session read'] as const)('offers recovery when the %s throws after Stop during leave', async failedStep => {
        const world = sessionWorld();
        const result = await world.move(BENS, {
            targetPath: '/target',
            workspaceAction: { kind: 'linked_workspace' },
            ...(failedStep === 'metadata write'
                ? { updateMetadata: async () => { throw new Error('metadata write'); } }
                : { readSession: async () => { throw new Error('Session read'); } }),
            runWorkspaceHandoff: async (_source, receive) => {
                await expect(receive({ phase: 'leave' }, {} as Parameters<typeof receive>[1])).rejects.toThrow(failedStep);
                return { ok: false, errorCode: 'target_unavailable', errorMessage: 'Could not leave' };
            },
        });
        expect(world.steps).toEqual(['stop']);
        expect(result).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'Could not leave',
            details: { handoffRecovery: { kind: 'session_handoff_source_stopped' } } });
    });

    it.each(['workspace_sync_conflict', 'outcome_unknown'])('derives recovery from a %s result after a lost leave reply', async errorCode => {
        const world = sessionWorld();
        const result = await world.move(BENS, {
            targetPath: '/target',
            workspaceAction: { kind: 'linked_workspace' },
            runWorkspaceHandoff: async (_source, receive) => {
                await receive({ phase: 'leave' }, {} as Parameters<typeof receive>[1]);
                return { ok: false, errorCode, errorMessage: errorCode, details: { reason: 'reply_lost',
                    ...(errorCode === 'outcome_unknown' ? { handoffRecovery: { kind: 'session_handoff_source_stopped' } } : {}) } };
            },
        });
        expect(world.steps).toEqual(['stop', 'write']);
        expect(result).toEqual({ ok: false, errorCode, error: errorCode, details: { reason: 'reply_lost',
            ...(errorCode === 'workspace_sync_conflict' ? { handoffRecovery: { kind: 'session_handoff_source_stopped' } } : {}) } });
    });

    it('uses the App start refusal after resuming the source when the Agent is missing', async () => {
        const world = sessionWorld();
        const refused = { ok: false as const, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING, error: 'Agent is missing' };
        const result = await world.move(BENS, {
            targetPath: '/target',
            workspaceAction: { kind: 'linked_workspace' },
            startThere: async () => refused,
            runWorkspaceHandoff: async (_source, receive) => {
                const authorization = {} as Parameters<typeof receive>[1];
                expect(await receive({ phase: 'leave' }, authorization)).toEqual({ ok: true });
                expect(await receive({ phase: 'start', handoffId: 'move', targetPath: '/target' }, authorization))
                    .toMatchObject({ ok: false, errorCode: refused.errorCode });
                return { ok: false, errorCode: refused.errorCode, errorMessage: 'Could not start',
                    details: { handoffRecovery: { kind: 'session_handoff_source_stopped' } } };
            },
        });
        expect(world.steps).toEqual(['stop', 'write', 'resume']);
        expect(result).toEqual(refused);
    });

    it.each([[OWN, BENS], [BENS, OWN]])('uses the latest transcript for a still-stopped Session (%s to %s)', async (source, target) => {
        const world = sessionWorld({ machineId: source });
        const resumedAtSeq: number[] = [];
        const startedAtSeq: number[] = [];
        const result = await world.move(target, {
            targetPath: '/target',
            workspaceAction: { kind: 'relationship', relationshipId: 'link', flushBeforeCommit: true },
            startThere: async (_moved, from) => {
                if (!('movesSession' in from)) throw new Error('Expected to move the Session');
                expect(world.read().active).toBe(false);
                const leftAt = await from.movesSession.leave();
                if (typeof leftAt !== 'number') return leftAt;
                startedAtSeq.push(leftAt);
                expect(from.movesSession.recap).toMatchObject({ beganAsFork: true });
                return { ok: true };
            },
            resumeHere: async current => {
                expect(world.read().active).toBe(false);
                resumedAtSeq.push(current.seq);
                return null;
            },
            runWorkspaceHandoff: async (_source, receive) => {
                const authorization = {} as Parameters<typeof receive>[1];
                expect(await receive({ phase: 'leave' }, authorization)).toEqual({ ok: true });
                world.advanceTranscript(11);
                world.write({ ...world.metadata(), forkV1: {
                    v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 3, createdAtMs: 1, strategy: 'replay',
                } });
                expect(await receive({ phase: 'start', handoffId: 'move', targetPath: '/target' }, authorization)).toEqual({ ok: true });
                return { ok: true, result: { handoffId: 'move', workspace: { kind: 'relationship', relationshipId: 'link', created: false },
                    status: { handoffId: 'move', status: 'completed', phase: 'finalizing', recoveryActions: [] } } };
            },
        });
        expect(result).toMatchObject({ ok: true });
        expect(world.steps.filter(step => step === 'stop')).toHaveLength(1);
        if (target === BENS) {
            expect(startedAtSeq).toEqual([11]);
            expect(world.metadata().moveRecapV1).toMatchObject({ seenSeq: 11 });
        } else {
            expect(resumedAtSeq).toEqual([11]);
        }
    });

    it('refuses to create a new link on return before leaving', async () => {
        const world = sessionWorld({ machineId: BENS, path: '/home/ben/app' });
        const result = await world.move(OWN, {
            workspaceAction: { kind: 'linked_workspace' },
            runWorkspaceHandoff: async () => { throw new Error('An unselected Workspace Sync link cannot lead the return'); },
        });
        expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(world.steps).toEqual([]);
    });

    it('writes and starts nothing when the Session could not be stopped, or when files should come along', async () => {
        const world = sessionWorld();
        const busy = { ok: false as const, errorCode: 'session_stop_requested', error: 'Still stopping.' };
        expect(await world.move(BENS, { stop: async () => busy })).toEqual(busy);
        expect(await world.move(BENS, { workspaceAction: { kind: 'linked_workspace' } })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(world.steps).toEqual([]);
    });

    it.each([
        ['between two own computers', 'machine-other', {}, {}],
        ['whose messages are only on its computer', BENS, {}, { currentStorageState: 'machine_only' }],
    ] as const)('is not the way for a Session %s', async (_name, target, metadata, facts) => {
        const world = sessionWorld(metadata, facts);
        expect(await world.move(target)).toBeNull();
        expect(world.steps).toEqual([]);
    });

    it('moves a plain Session to a shared Can use computer and back without a data key', async () => {
        const world = sessionWorld({}, { encryptionMode: 'plain' });
        const readForeignMachineRole = (id: string) => id === BENS ? 'use' as const : undefined;
        const readDataKey = async () => { throw new Error('A plain Session has no data key'); };
        const access = { readForeignMachineRole, readDataKey };

        expect(await world.move(BENS, { ...access, targetPath: '/home/ben/app' })).toMatchObject({ ok: true });
        expect(world.started[0]?.[1]).toMatchObject({ movesSession: { sessionId: 'session-1', dataKey: null } });
        expect(world.metadata().machineId).toBe(BENS);

        expect(await world.move(OWN, { ...access, targetPath: '/home/ada/app' })).toMatchObject({ ok: true });
        expect(world.resumed[0]?.[1]).toEqual({ machineId: OWN, basePath: '/home/ada/app' });
        expect(world.metadata().machineId).toBe(OWN);
    });

    it('keeps a plain Direct Session on the native path even with only Can use', async () => {
        const world = sessionWorld({}, { encryptionMode: 'plain', currentStorageState: 'machine_only' });
        expect(await world.move(BENS, { readForeignMachineRole: id => id === BENS ? 'use' : undefined })).toBeNull();
        expect(world.steps).toEqual([]);
    });

    it.each([[OWN, BENS], [BENS, OWN]])('uses the recap for a plain Session when the shared computer is Restricted, also with Can manage %s \u2192 %s', async (source, target) => {
        const world = sessionWorld({ machineId: source }, { encryptionMode: 'plain' });
        const access = { isForeignMachineRestricted: (id: string) => id === BENS, targetPath: '/home/ada/app' };
        expect(await world.move(target, { ...access, workspaceAction: { kind: 'linked_workspace' } })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(world.steps).toEqual([]);
        expect(await world.move(target, access)).toMatchObject({ ok: true });
        expect(world.metadata().machineId).toBe(target);
    });

    it.each([[OWN, BENS], [BENS, OWN]])('keeps the native move for a plain Session with Can manage %s → %s', async (source, target) => {
        const world = sessionWorld({ machineId: source }, { encryptionMode: 'plain' });
        expect(await world.move(target)).toBeNull();
        expect(world.steps).toEqual([]);
    });

    it('moves a plain Session between two Full guest computers by recap', async () => {
        const world = sessionWorld({ machineId: BENS }, { encryptionMode: 'plain' });
        expect(await world.move('machine-grace', { readForeignMachineRole: () => 'manage' })).toMatchObject({ ok: true });
        expect(world.started[0]?.[1]).toMatchObject({ movesSession: { sessionId: 'session-1', dataKey: null } });
        expect(world.metadata().machineId).toBe('machine-grace');
    });

    it('refuses a Direct Session between two Full guest computers before stopping it', async () => {
        const world = sessionWorld({ machineId: BENS }, { encryptionMode: 'plain', currentStorageState: 'machine_only' });
        expect(await world.move('machine-grace', { readForeignMachineRole: () => 'manage' })).toMatchObject({ ok: false, errorCode: 'handoff_guest_unsupported' });
        expect(world.steps).toEqual([]);
    });

    it('tells the other computer that the first messages belong to a Session it can not read', async () => {
        const world = sessionWorld({ forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 3, createdAtMs: 1, strategy: 'replay' } });
        await world.move(BENS);
        expect(world.started[0]?.[1]).toMatchObject({ movesSession: { recap: { beganAsFork: true } } });
    });

    describe('with a copy', () => {
        const ben = { machineId: BENS, path: '/home/ben/app' };

        it('starts a new Session beside this one, as this one runs, and leaves this one alone', async () => {
            const agentAccountSettings = { v: 1, agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, decisions: { fixture: {
                value: 'disabled', decision: { status: 'available', source: 'team', lock: { organization: 'Team' }, groupConflict: false },
            } } } as const;
            const otherCandidate = { v: 1, agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, decisions: { fixture: {
                value: 'enabled', decision: { status: 'available', source: 'member', lock: null, groupConflict: false },
            } } } as const;
            const mixedPoolSettings = retainAgentAccountStartSettingsV1(
                retainAgentAccountStartSettingsV1(undefined, otherCandidate), agentAccountSettings,
            );
            const world = sessionWorld({ ...ben, allowedTools: ['Read'], workspaceWrites: 'deny', permissionMode: 'plan',
                workCapacityV1: { v: 1, limit: 4, workflowShares: { 'active-run': 3 }, requestedWorkflowShares: { 'active-run': 2 } },
                work: { sessionStartSettingsV1: mixedPoolSettings } });
            const before = world.metadata();
            expect(await world.move(OWN, { copy: { upToSeqInclusive: 4, firstPrompt: false, draft: { text: 'Say it shorter', sourceMessageId: 'message-5' } } }))
                .toMatchObject({ ok: true, copySessionId: 'copy-1' });
            expect(world.steps).toEqual(['start']);
            expect(world.metadata()).toEqual(before);
            expect(world.started[0]?.[0]).toMatchObject({ context: { workspaceWrites: 'deny' }, start: { executionTarget: { machineId: OWN },
                allowedTools: ['Read'], permissionMode: 'plan' } });
            expect(world.started[0]?.[1]).toEqual({ copiesSession: { agentAccountSettings, recap: { maxSeedChars: 9000, copies: { sessionId: 'session-1', upToSeqInclusive: 4,
                sessionKeyDigest: digestScopedSessionKey('session-1', createSessionDataKeyFixture()) } }, workCapacityLimit: 4, ownerMetadata: {
                forkV1: { v: 1, parentSessionId: 'session-1', parentCutoffSeqInclusive: 4, createdAtMs: expect.any(Number), strategy: 'replay', requestId: 'request-1' },
                forkInitialPromptV1: { v: 1, createdAtMs: expect.any(Number), text: 'Say it shorter', sourceMessageId: 'message-5' } } } });
        });

        it('starts empty from the first message', async () => {
            const world = sessionWorld(ben);
            await world.move(BENS, { copy: { upToSeqInclusive: 0, firstPrompt: true, draft: { text: 'Hello', sourceMessageId: 'message-1' } } });
            expect(world.started[0]?.[1]).toMatchObject({ copiesSession: { ownerMetadata: { forkV1: { strategy: 'first_prompt', parentCutoffSeqInclusive: 0 } } } });
            expect(world.started[0]?.[1]).not.toHaveProperty('copiesSession.recap');
            expect(world.started[0]?.[1]).not.toHaveProperty('copiesSession.workCapacityLimit');
        });

        it('passes the computer\u2019s refusal on, and is not the way for a Session that is not encrypted', async () => {
            const refused = { ok: false as const, errorCode: 'context_unavailable', error: 'Try again.' };
            const copy = { upToSeqInclusive: 4, firstPrompt: false };
            expect(await sessionWorld(ben).move(BENS, { copy, startThere: async () => refused })).toEqual(refused);
            expect(await sessionWorld(ben, { encryptionMode: 'plain' }).move(BENS, { copy })).toBeNull();
        });
    });
});
