import { describe, expect, it } from 'vitest';

import { AccountSelfProfileV1Schema } from '../account/profile.js';
import { AccountSettingsSchema } from '../account/settings/accountSettings.js';
import { ArtifactHttpReadV1Schema } from '../artifacts/artifactAccessV1.js';
import { ArtifactHeaderMetadataV1Schema } from '../artifacts/artifactActionsV1.js';
import { ArtifactBodyEnvelopeV1Schema } from '../artifacts/artifactBinaryV1.js';
import { openPlainArtifactRevisionDetailsV1 } from '../artifacts/artifactRevisionDetailsV1.js';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '../artifacts/deploymentArtifactKindsV1.js';
import { WorkBoardV1Schema } from '../boards/workBoardV1.js';
import { PluginMarketplaceCapabilityDataV1Schema } from '../capabilities/pluginMarketplace.js';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '../daemon/contributionRegistryProjection.js';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptGetResultV1Schema } from '../deployments/deploymentActionsV1.js';
import { DeploymentLogsReadSuccessV1Schema } from '../deployments/deploymentReadsV1.js';
import { DeploymentOwnServerContentV1Schema } from '../deployments/deploymentReceiptContentV1.js';
import { DeploymentTargetLinkContentV1Schema } from '../deployments/deploymentTargetLinkContentV1.js';
import { DiscussionOpenedMessageV1Schema, DiscussionOpenedSummaryV1Schema, DiscussionReplyInputV1Schema } from '../discussions/actions.js';
import { MachinePublishedRowV1Schema } from '../machines/machineContentKeyTransitionV1.js';
import { MachinePublishedMetadataV1Schema } from '../machines/machinePublishedContentV1.js';
import { DEFAULT_MACHINE_ONLINE_GRACE_MS, isMachineOnlineV1 } from '../machines/machineReachabilityV1.js';
import { decodePlainMachineStoredContent } from '../machines/machineStoredContent.js';
import { MachinePoolViewV1Schema } from '../machines/pools/v1.js';
import { MachineVitalsHistoryV1Schema } from '../machines/vitals/machineVitalsHistoryV1.js';
import { MachineVitalsHostFactsV1Schema, MachineVitalsSampleV1Schema } from '../machines/vitals/machineVitalsSampleV1.js';
import { ProjectAccountRowV1Schema } from '../projects/projectAccountRowsV1.js';
import { ProjectSourceV1Schema } from '../projects/sources/projectSourceV1.js';
import { RegistryItemV1Schema } from '../registries/registryItemsV1.js';
import { RegistrySourceDescriptorV1Schema } from '../registries/registrySourcesV1.js';
import { ReviewArtifactBodyV1Schema } from '../reviews/reviewArtifactV1.js';
import { V2SessionRecordSchema } from '../sessions/control/contract.js';
import { SessionMessageV1Schema } from '../sessions/messages/sessionMessagesPageV1.js';
import { TranscriptRawRecordV1Schema } from '../sessions/messages/transcriptRawRecordV1.js';
import { SessionSharedMetadataV1Schema, SessionOwnerMetadataEnvelopeV1Schema } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { SessionOrganizationSnapshotSchema } from '../sessions/organization/snapshot.js';
import { decodePlainArtifactStoredContent } from '../storage/artifactStoredContent.js';
import { TeamIdentityConnectionV1Schema } from '../teams/identity/connection.js';
import { TeamMembershipV1Schema } from '../teams/membership.js';
import { TeamSummaryV1Schema } from '../teams/projections.js';
import { WorkflowDefinitionV1Schema } from '../workflows/workflowV1.js';
import { WorkflowRunStateV1Schema } from '../workflows/workflowRunStateV1.js';
import { WorkflowRunSummaryV1Schema } from '../workflows/workflowProgressV1.js';
import { WorkflowInvocationListResultV1Schema } from '../workflows/actionsV1.js';
import { createDemoApprovalContinuation, createDemoGenericReply, createDemoStory } from './story.js';

const at = 1_800_000_000_000;

describe('shared Northstar demo story', () => {
    it('resolves every boot Session and transcript wire record from the injected epoch', () => {
        const first = createDemoStory(at);
        const next = createDemoStory(at + 60_000);
        expect(first.sessions).toHaveLength(4);
        expect(next.sessions[0].updatedAt - first.sessions[0].updatedAt).toBe(60_000);
        for (const row of [...first.sessions, first.waitingSession, ...first.ambient.map(event => event.session)]) {
            V2SessionRecordSchema.parse(row);
            SessionSharedMetadataV1Schema.parse(JSON.parse(row.metadata));
            SessionOwnerMetadataEnvelopeV1Schema.parse(row.ownerMetadata);
        }
        const continuations = (['approve', 'deny', 'stop'] as const).map(decision =>
            createDemoApprovalContinuation({ decision, firstSeq: first.featuredTurn.length + 1, nowMs: at }));
        expect(continuations[2][0]).toMatchObject({ atMs: 0 });
        const messages = [
            ...first.featuredTurn,
            ...first.sessionMessages.flatMap(group => group.messages),
            ...first.ambient.map(event => event.message),
            ...continuations.flatMap(steps => steps.map(step => step.message)),
            ...createDemoGenericReply({ turnId: 'demo-generic', prompt: 'Check the release', firstSeq: 8, nowMs: at }),
        ];
        for (const message of messages) {
            SessionMessageV1Schema.parse(message);
            TranscriptRawRecordV1Schema.parse(message.content.v);
        }
        expect(first.arrival.map(step => step.atMs)).toEqual(first.arrival.map(step => step.atMs).sort((a, b) => a - b));
        expect(first.arrival[0]?.atMs).toBe(0);
        expect(first.arrival.at(-1)).toEqual({ kind: 'approval', requestId: first.pendingApproval.id, atMs: 12_500 });
        expect(first.ambient.map(event => event.atMs)).toEqual([7000, 11000]);
        const ids = new Set(first.featuredTurn.map(message => message.id));
        for (const step of first.arrival) {
            if ('recordId' in step) expect(ids.has(step.recordId)).toBe(true);
        }
        expect(first.ambient.map(event => [event.session.latestTurnStatus, event.session.unreadSince])).toEqual([
            ['completed', null], ['completed', at + 11_000],
        ]);
    });

    it('opens every browse record against the corresponding protocol schema', () => {
        const story = createDemoStory(at, 'demo-home');
        AccountSelfProfileV1Schema.parse(story.profile);
        expect(AccountSettingsSchema.parse(story.settings)).toMatchObject(story.settings);
        SessionOrganizationSnapshotSchema.parse(story.organization);
        for (const row of story.machines) {
            MachinePublishedRowV1Schema.parse(row);
            MachinePublishedMetadataV1Schema.parse(decodePlainMachineStoredContent(row.metadata ?? ''));
        }
        expect(story.machines[0].id).toBe('workstation-dev');
        for (const pool of story.machinePools) MachinePoolViewV1Schema.parse(pool);
        MachineVitalsHostFactsV1Schema.parse(story.vitals.facts);
        MachineVitalsSampleV1Schema.parse(story.vitals.sample);
        MachineVitalsHistoryV1Schema.parse(story.vitals.history);
        for (const artifact of story.artifacts) {
            ArtifactHttpReadV1Schema.parse(artifact);
            const header = ArtifactHeaderMetadataV1Schema.parse(decodePlainArtifactStoredContent(artifact.header));
            expect(openPlainArtifactRevisionDetailsV1({
                artifactId: artifact.id, bodyVersion: artifact.bodyVersion, provenance: artifact.provenance,
            })).toMatchObject({ savedBy: { kind: 'person', accountId: artifact.ownerAccountId } });
            const { body } = ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(artifact.body));
            if (artifact.id === 'demo-artifact-review') {
                expect(typeof body).toBe('string');
                ReviewArtifactBodyV1Schema.parse(JSON.parse(String(body)));
            }
            if (header.kind === DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1) {
                DeploymentOwnServerContentV1Schema.parse(JSON.parse(String(body)));
            }
            if (header.kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1) {
                DeploymentTargetLinkContentV1Schema.parse(JSON.parse(String(body)));
            }
        }
        for (const row of story.projects.rows) ProjectAccountRowV1Schema.parse(row);
        for (const source of story.projects.sources) ProjectSourceV1Schema.parse(source);
        WorkBoardV1Schema.parse(story.board);
        DiscussionOpenedSummaryV1Schema.parse(story.discussion.summary);
        for (const row of story.discussion.messages) DiscussionOpenedMessageV1Schema.parse(row);
        expect(DiscussionReplyInputV1Schema.parse(story.discussion.reply)).toMatchObject({
            discussionId: story.discussion.summary.id,
            replyTarget: { kind: 'message', messageId: story.discussion.messages[0].id },
        });
        WorkflowDefinitionV1Schema.parse(story.workflow.definition);
        for (const step of story.workflow.runSteps) {
            WorkflowRunStateV1Schema.parse(step.state);
            const run = WorkflowRunSummaryV1Schema.parse(step.run);
            const { invocations } = WorkflowInvocationListResultV1Schema.parse(step.invocations);
            expect(run.state).toBe(step.state);
            expect(invocations.every(invocation => invocation.runId === run.id)).toBe(true);
            expect(run.stepProgress?.completed).toBe(invocations.filter(invocation =>
                invocation.parentRecordId !== null && invocation.lifecycle === 'completed').length);
        }
        expect(story.workflow.runSteps.at(-1)?.run.state).toBe('succeeded');
        // A viewer sends the revisions it holds and gets only the rows whose revision moved on.
        const revisionByLifecycle = new Map<string, string>();
        for (const { invocations } of story.workflow.runSteps) for (const row of invocations.invocations) {
            if (row.parentRecordId === null) continue;
            const held = revisionByLifecycle.get(`${row.id}:${row.contentRevision}`);
            expect(held ?? row.lifecycle, `${row.id} at revision ${row.contentRevision}`).toBe(row.lifecycle);
            revisionByLifecycle.set(`${row.id}:${row.contentRevision}`, row.lifecycle);
        }
        RegistrySourceDescriptorV1Schema.parse(story.plugins.source);
        for (const item of story.plugins.items) RegistryItemV1Schema.parse(item);
        PluginMarketplaceCapabilityDataV1Schema.parse(story.plugins.capability);
        const { projection } = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(story.plugins.contributions);
        expect(Object.keys(projection.installedPackagesById))
            .toEqual(story.plugins.items.map(item => item.summary.itemId));
        expect(Object.values(projection.actionsById)).toEqual([
            expect.objectContaining({ pluginId: story.plugins.items[0].summary.itemId }),
        ]);
        TeamSummaryV1Schema.parse(story.team.summary);
        for (const member of story.team.members) TeamMembershipV1Schema.parse(member);
        for (const connection of story.team.connections) TeamIdentityConnectionV1Schema.parse(connection);
        DeploymentEnvironmentGetResultV1Schema.parse(story.deployment.environment);
        DeploymentReceiptGetResultV1Schema.parse(story.deployment.receipt);
        for (const page of story.deployment.logPages) DeploymentLogsReadSuccessV1Schema.parse(page);

        expect(story.board.source.picked.map(item => item.qualifiedId.id)).toEqual(story.sessions.map(session => session.id));
        expect(story.plugins.capability.installedPlugins?.map(plugin => plugin.pluginId))
            .toEqual(story.plugins.items.map(item => item.summary.itemId));
        const { environment, receipt, targetLink } = story.deployment;
        expect(environment.environment.serverId).toBe(story.serverId);
        expect(story.artifacts.map(artifact => artifact.id)).toEqual(expect.arrayContaining([
            environment.environment.contentArtifactId, receipt.deployment.contentArtifactId, targetLink.contentArtifactId,
        ]));
    });

    it('keeps the checkout file and terminal recording aligned with the featured turn', () => {
        const story = createDemoStory(at);
        const { checkout } = story;
        const transcript = JSON.stringify(story.featuredTurn.map(record => record.content.v));
        expect(checkout.root).toBe(story.sessionSpec.find(session => session.id === story.featuredSessionId)?.path);
        expect(checkout.files[checkout.diff.path]).toBe(checkout.diff.after);
        expect(checkout.diff.before).not.toBe(checkout.diff.after);
        for (const text of [checkout.diff.before, checkout.diff.after, checkout.terminal.command,
            checkout.terminal.frames.join('').replaceAll('\r\n', '\n').trimEnd()]) {
            expect(transcript).toContain(JSON.stringify(text).slice(1, -1));
        }
    });

    it('keeps the recorded Machine presence after the legacy heartbeat grace expires', () => {
        const story = createDemoStory(at);
        const later = at + DEFAULT_MACHINE_ONLINE_GRACE_MS + 1;
        expect(story.machines.map(machine => isMachineOnlineV1(machine, later))).toEqual([true, false]);
    });
});
