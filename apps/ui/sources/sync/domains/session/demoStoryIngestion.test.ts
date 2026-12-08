import { expect, it } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createDemoApprovalContinuation, createDemoGenericReply, createDemoStory } from '@happier-dev/protocol/demo/story';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { normalizePlainMachineRow } from '@/sync/domains/machines/normalizePlainMachineRow';
import { normalizePlainArtifactRow } from '@/sync/domains/artifacts/normalizePlainArtifactRow';
import { normalizePlainSessionRow } from './normalizePlainSessionRow';

const nowMs = 1_800_000_000_000;

it('opens each seeded Session for the real list and the permission footer', () => {
    const story = createDemoStory(nowMs);
    const options = { accountMode: 'plain', serverId: story.serverId } as const;
    const sessions = story.sessions.map(row => normalizePlainSessionRow(V2SessionRecordSchema.parse(row), options));
    expect(sessions.map(session => (session.ownerMetadataView ?? session.metadata)?.name))
        .toEqual(story.sessionSpec.map(session => session.name));
    expect(sessions.map(session => session.ownerMetadataView?.machineId))
        .toEqual(story.sessionSpec.map(() => story.machines[0].id));
    const waiting = normalizePlainSessionRow(story.waitingSession, options);
    expect(waiting.agentState?.requests?.[story.pendingApproval.id]).toMatchObject({
        tool: 'Bash',
        arguments: { command: 'yarn deploy:preview checkout' },
    });
    expect(waiting.canApprovePermissions).toBe(true);
    for (const event of story.ambient) {
        const session = normalizePlainSessionRow(V2SessionRecordSchema.parse(event.session), options);
        expect(session.latestTurnStatus).toBe('completed');
        expect(session.latestReadyEventSeq).toBe(event.message.seq);
    }
});

it('opens each recorded transcript message through the production transcript normalizer', () => {
    const story = createDemoStory(nowMs);
    const continuations = (['approve', 'deny', 'stop'] as const).flatMap(decision =>
        createDemoApprovalContinuation({ decision, firstSeq: story.featuredTurn.length + 1, nowMs }));
    const genericReply = createDemoGenericReply({ turnId: 'demo-generic', prompt: 'Review checkout', firstSeq: 1, nowMs });
    const messages = [...story.featuredTurn, ...story.sessionMessages.flatMap(group => group.messages),
        ...story.ambient.map(event => event.message), ...continuations.map(step => step.message), ...genericReply];
    for (const record of messages) {
        const normalized = normalizeRawMessage(record.id, record.localId ?? null, record.createdAt, record.content.v, { seq: record.seq });
        expect(normalized, record.id).toMatchObject({ id: record.id, seq: record.seq });
    }
});

it('opens the Machine roster and every Artifact through the production plain projections', () => {
    const story = createDemoStory(nowMs);
    for (const row of story.machines) {
        MachinePublishedRowV1Schema.parse(row);
        const machine = normalizePlainMachineRow(row);
        expect(machine).toMatchObject({ id: row.id, active: row.active, availability: { kind: 'available' } });
        expect(machine.metadata?.homeDir).toBeTruthy();
    }
    const [row] = story.machines;
    expect(normalizePlainMachineRow({ ...row, metadata: null }).availability).toEqual({
        kind: 'locked', reason: 'content_unreadable',
    });

    const documents = story.artifacts.map(row => {
        const opened = normalizePlainArtifactRow(ArtifactHttpReadV1Schema.parse(row), { includeBody: true });
        expect(opened).toMatchObject({ id: row.id, isDecrypted: true,
            provenance: { savedBy: { kind: 'person', accountId: story.cast.maya.id } } });
        expect(opened.body).toEqual(expect.any(String));
        expect(opened.sessions).toEqual(expect.arrayContaining([expect.any(String)]));
        return { artifactId: opened.id, header: opened.rawHeader ?? {}, body: opened.body ?? null,
            revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
    });
    const { environment, receipt, targetLink } = story.deployment;
    expect(readDeploymentEnvironmentArtifactV1(environment.environment,
        documents.find(row => row.artifactId === environment.environment.contentArtifactId) ?? null))
        .toMatchObject({ ok: true, content: { name: 'Northstar storefront' } });
    expect(readDeploymentReceiptArtifactV1(receipt.deployment,
        documents.find(row => row.artifactId === receipt.deployment.contentArtifactId) ?? null))
        .toMatchObject({ ok: true, content: { steps: expect.arrayContaining([expect.objectContaining({ state: 'succeeded' })]) } });
    expect(readDeploymentTargetLinkArtifactV1(targetLink,
        documents.find(row => row.artifactId === targetLink.contentArtifactId) ?? null))
        .toMatchObject({ ok: true });
});
