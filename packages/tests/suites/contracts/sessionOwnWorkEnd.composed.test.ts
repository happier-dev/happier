import { describe, expect, it } from 'vitest';

import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    SessionOwnerMetadataEnvelopeV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
    clearSessionExplicitStopV1FromMetadata,
    writeSessionExplicitStopV1ToMetadata,
} from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { ToolCallMessage } from '@happier-dev/session-core/messages';

import type { Metadata } from '../../../../apps/cli/src/api/types';
import { applySessionLifecycleExit } from '../../../../apps/cli/src/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { applySessionRunnerStart } from '../../../../apps/cli/src/agent/runtime/identity/metadata/runnerStart';
import { applyStartupMetadataUpdateToSession } from '../../../../apps/cli/src/agent/runtime/startupMetadataUpdate';
import { retireSessionRunnerMetadata } from '../../../../apps/cli/src/session/metadata/sessionRunnerMetadata';
import { projectSessionLayout1OwnerMetadata } from '../../../../apps/ui/sources/sync/domains/session/projectSessionLayout1OwnerMetadata';
import { readSessionOwnerMetadataView } from '../../../../apps/ui/sources/sync/domains/session/readSessionOwnerMetadataView';
import { deriveSessionSubagents } from '../../../../apps/ui/sources/sync/domains/session/subagents/deriveSessionSubagents';

const born = 1_800_000_000_000;
const ended = born + 10_000;
const resumed = born + 20_000;

const start = {
    hostPid: 101, hostProcessStartTimeMs: born, startedAtMs: born,
    machineId: 'machine-1', attachMetadataIdentityPolicy: null, reportedMetadata: undefined,
};
const sessionMetadata: Metadata = {
    path: '/repo', host: 'machine', homeDir: '/home/user',
    happyHomeDir: '/home/user/.happier', happyLibDir: '', happyToolsDir: '',
    machineId: 'machine-1', flavor: 'codex',
};
const stop = { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: ended - 1 } as const;

function ownerView(metadata: Metadata, active = true) {
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error(owner.unsupportedFields.join(', '));
    const envelope = SessionOwnerMetadataEnvelopeV1Schema.parse(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata));
    if (envelope.t !== 'plain') throw new Error('Expected the plain owner envelope');
    const projection = projectSessionLayout1OwnerMetadata({
        sharedMetadata: { v: 1 },
        ownerMetadataRead: { kind: 'owner', ownerMetadataEnvelope: envelope, ownerMetadata: envelope.v },
    });
    if (projection.kind !== 'owner') throw new Error('Expected the projected owner view');
    return {
        metadataLayoutVersion: 1 as const,
        metadata: null,
        ownerMetadataView: projection.ownerMetadataView,
        active,
        activeAt: resumed,
        presence: 'online' as const,
        archivedAt: null,
        latestTurnStatus: null,
        lastRuntimeIssue: null,
    };
}

function helper(id: string, createdAt: number, done = false): ToolCallMessage {
    return {
        id, kind: 'tool-call', localId: null, createdAt, children: [],
        tool: {
            id, name: 'SubAgent', state: done ? 'completed' : 'running',
            input: {}, result: { status: done ? 'completed' : 'running' },
            createdAt, startedAt: createdAt, completedAt: done ? createdAt + 1 : null, description: null,
        },
    };
}

function statuses(session: ReturnType<typeof ownerView>, ...messages: ToolCallMessage[]) {
    return Object.fromEntries(deriveSessionSubagents({ session, messages, nowMs: resumed + 5_000 })
        .map(row => [row.transcript.toolId, row.status]));
}

describe('previous own work across Session runner startup', () => {
    it('keeps the clean Stop time in the owner view after startup on the same host', () => {
        const old = helper('old', born + 1_000);
        const running = applySessionRunnerStart(sessionMetadata, start);
        expect(statuses(ownerView(running), old)).toEqual({ old: 'running' });
        const stopped = writeSessionExplicitStopV1ToMetadata(applySessionLifecycleExit(running, { stoppedAt: ended }), stop);
        expect(statuses(ownerView(stopped, false), old)).toEqual({ old: 'cancelled' });
        const nextStart = { ...start, startedAtMs: resumed, replacesOwnWork: true };
        const again = clearSessionExplicitStopV1FromMetadata(applySessionRunnerStart(stopped, nextStart), stop.requestId);
        const replayed = applySessionRunnerStart(again, nextStart);
        expect(readSessionOwnerMetadataView(ownerView(replayed))).toMatchObject({
            lifecycleState: 'running', lifecycleStateSince: resumed, previousOwnWorkEndedAtMs: ended,
        });
    });

    it('moves the cutoff on a second Stop and keeps it across reattachment to the same process', () => {
        const firstStart = { ...start, startedAtMs: resumed, replacesOwnWork: true };
        const firstStop = applySessionLifecycleExit(applySessionRunnerStart(sessionMetadata, start), { stoppedAt: ended });
        const firstResume = applySessionRunnerStart(firstStop, firstStart);
        const secondEnd = resumed + 10_000;
        const secondStop = applySessionLifecycleExit(firstResume, { stoppedAt: secondEnd });
        const secondStart = { ...firstStart, startedAtMs: secondEnd + 10_000 };
        const secondResume = applySessionRunnerStart(secondStop, secondStart);
        expect(readSessionOwnerMetadataView(ownerView(secondResume))?.previousOwnWorkEndedAtMs).toBe(secondEnd);

        const reattached = applySessionRunnerStart(secondResume, { ...start, startedAtMs: secondEnd + 20_000 });
        expect(readSessionOwnerMetadataView(ownerView(reattached))).toMatchObject({
            lifecycleStateSince: secondStart.startedAtMs, previousOwnWorkEndedAtMs: secondEnd,
        });
    });

    it('keeps the adopted Agent and its working helper across a service replacement', () => {
        const running = applySessionRunnerStart(sessionMetadata, start);
        const retired = retireSessionRunnerMetadata(running, { pid: start.hostPid, startTimeMs: born });
        const replacement = { ...start, hostPid: 102, hostProcessStartTimeMs: ended, startedAtMs: resumed };
        const adopted = ownerView(applySessionRunnerStart(retired, replacement));
        expect(readSessionOwnerMetadataView(adopted)?.previousOwnWorkEndedAtMs).toBeUndefined();
        expect(statuses(adopted, helper('old', born + 1_000))).toEqual({ old: 'running' });
    });

    it('uses the owner startup time after crash cleanup has removed the runner and there was no open Turn', async () => {
        const running = applySessionRunnerStart(sessionMetadata, start);
        let metadata: Metadata = retireSessionRunnerMetadata(running, { pid: start.hostPid, startTimeMs: born });
        expect(metadata.lifecycleState).toBeUndefined();
        await applyStartupMetadataUpdateToSession({
            session: { updateMetadata: update => { metadata = update(metadata); } },
            next: { ...sessionMetadata, hostPid: 102, hostProcessStartTimeMs: ended },
            nowMs: resumed, replacesOwnWork: true, permissionModeOverride: null, mode: 'attach',
        });
        expect(readSessionOwnerMetadataView(ownerView(metadata))).toMatchObject({
            lifecycleState: 'running', lifecycleStateSince: resumed, previousOwnWorkEndedAtMs: resumed,
        });
    });

    it('keeps externally run helpers independent of Happier startup', () => {
        const linked: Metadata = {
            ...sessionMetadata,
            externalSessionV1: {
                v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'remote-1', linkedAtMs: born,
                source: { kind: 'codexHome', home: 'user' },
            },
        };
        const observation = ownerView(applySessionRunnerStart(linked, { ...start, replacesOwnWork: true }));
        expect(readSessionOwnerMetadataView(observation)?.previousOwnWorkEndedAtMs).toBeUndefined();
        expect(statuses(observation, helper('external', born + 1_000))).toEqual({ external: 'running' });
    });
});
