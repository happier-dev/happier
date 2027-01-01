import { describe, expect, it } from 'vitest';
import { PortableComposerAttachmentV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { AuthoredExecutableParticipantSelectionV1Schema } from '@happier-dev/protocol/discussions/executableParticipants';
import { SessionInitialTriggerV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { confirmIssueReviewers, readIssueReviewers, prepareIssueReviewerTriggers } from './issueReviewers';

const source = { pluginId: 'acme.ledger', localId: 'ledger' };
const ticket = PortableComposerAttachmentV1Schema.parse({
    v: 1, instanceId: 'fixture-ticket', attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
    key: 'ticket-204', value: { v: 1, entryRef: { source, kindId: 'ticket', collisionScope: 'acme/ledger', entryId: '204' },
        sourceInstance: { source, sourceInstanceId: 'b6226e41-f641-4c38-9af0-f08551555070' } },
    presentation: { label: 'Ticket 204', typeLabel: 'Ticket' },
});
const reviewer = AuthoredExecutableParticipantSelectionV1Schema.parse({
    kind: 'agent', choice: { kind: 'role', roleId: 'reviewer' },
    placement: { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/project' } },
});
if (reviewer.kind !== 'agent') throw new Error('Expected an Agent participant');

describe('issue reviewer selection on an existing New Session draft', () => {
    it('requires explicit selection and keeps the selected issue and edited request through reopening', () => {
        expect(readIssueReviewers([ticket], [])).toMatchObject({ subject: ticket, participants: [] });
        expect(prepareIssueReviewerTriggers([], [ticket], 'Fix a bug')).toEqual({ status: 'ready', triggers: [] });
        const confirmed = confirmIssueReviewers([], [ticket], ticket, [reviewer]);
        expect(confirmed).not.toBeNull();
        const reopened = JSON.parse(JSON.stringify(confirmed));
        expect(readIssueReviewers([ticket], reopened)).toMatchObject({ subject: ticket, participants: [reviewer] });
        const result = prepareIssueReviewerTriggers(reopened, [ticket], 'The person edited the request.');
        if (result.status !== 'ready') throw new Error('Expected the confirmed issue to be available');
        const [prepared] = result.triggers;
        const admittedShape = SessionInitialTriggerV1Schema.parse(prepared);
        expect(admittedShape.inputs).toEqual({ request: 'The person edited the request.', participants: [reviewer] });
        if (admittedShape.target.kind !== 'inline') throw new Error('Expected the authored panel definition');
        const steps = walkWorkflowBlocks(admittedShape.target.definition.blocks).filter(block => block.kind === 'step');
        expect(Object.fromEntries(steps.map(step => [step.id, step.document.attachments]))).toEqual({
            plan: [ticket],
            'participant-plan': [ticket],
            synthesis: [ticket],
        });
        expect(confirmIssueReviewers(reopened, [ticket], ticket, [])).toEqual([]);
    });

    it('refuses Send when the confirmed issue is removed or replaced', () => {
        const confirmed = confirmIssueReviewers([], [ticket], ticket, [reviewer])!;
        const replacement = { ...ticket, value: { ...ticket.value as object,
            sourceInstance: { source, sourceInstanceId: 'c97506a6-39b1-4267-8781-f87fcce716d3' } } };
        expect(confirmIssueReviewers([], [replacement], ticket, [reviewer])).toBeNull();
        expect(readIssueReviewers([replacement], confirmed)?.participants).toEqual([]);
        for (const attachments of [[], [replacement]]) {
            expect(prepareIssueReviewerTriggers(confirmed, attachments, 'Keep this text.')).toEqual({
                status: 'issue_unavailable',
            });
        }
    });
});
