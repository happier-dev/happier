import { describe, expect, it } from 'vitest';

import { isOriginalAccountExecutionAction, isOriginalTerminalExecutionAction, readExternalActionSessionSpawnAdmission } from './externalActionExecutionAuthorization';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

describe('Session authoring admission', () => {
    it('preserves an omitted Agent for the ordinary receiving creation owner', () => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'managed-child',
            input: { executionTarget: { serverId: 'home', machineId: 'guest' },
                directory: { kind: 'managed' } } });
        const admission = readExternalActionSessionSpawnAdmission(envelope, {
            serverId: 'home', target: { kind: 'machine', machineId: 'guest' },
        });
        expect(admission).toMatchObject({ executionTarget: { serverId: 'home', machineId: 'guest' },
            directory: { kind: 'managed' } });
        expect(admission).not.toHaveProperty('agentTarget');
    });

    it('preserves an omitted folder for the ordinary receiving creation owner', () => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'crew-row',
            input: { crewRowId: 'check', initialInput: { text: 'Check the plan' }, manager: { sessionId: 'lead-session' } } });
        const admission = readExternalActionSessionSpawnAdmission(envelope, {
            serverId: 'home', target: { kind: 'machine', machineId: 'guest' },
        });
        expect(admission).toEqual({ executionTarget: { serverId: 'home', machineId: 'guest' } });
    });
});

describe('paired terminal Action admission', () => {
    it('admits catalog Account roots and input-placed Provider Machine roots', () => {
        expect(isOriginalAccountExecutionAction('providers.connections.describe')).toBe(true);
        expect(isOriginalAccountExecutionAction('providers.defaults.set')).toBe(true);
        expect(isOriginalAccountExecutionAction('providers.connections.create_custom')).toBe(true);
        expect(isOriginalAccountExecutionAction('teams.list')).toBe(true);
        expect(isOriginalAccountExecutionAction('scm.hostingRepository.resolveAddress')).toBe(true);
    });
    it.each(['session.fork', 'session.message.send', 'session.board.item.upsert'])(
        'admits the catalog Session root %s without manufacturing requester provenance', actionId => {
            expect(isOriginalAccountExecutionAction(actionId)).toBe(true);
            expect(isOriginalTerminalExecutionAction(actionId)).toBe(true);
        },
    );

    it('admits a Home-minted Session permission decision root and leaves the decision to its approval policy', () => {
        // d22730f487e: a credentialed Home mint has no second presence floor; the
        // receiving Action's approval policy decides, and external credentials stay
        // refused by resolveCredentialActionAdmissionV1 (protocol invocationAuthority.test.ts).
        expect(isOriginalAccountExecutionAction('session.permission.respond')).toBe(true);
        expect(isOriginalTerminalExecutionAction('session.permission.respond')).toBe(true);
    });

    it.each(['search.conversations', 'ui.find', 'workspace.tabs.list'])(
        'admits client Action %s only with installed Session provenance', actionId => {
            const origin = {
                sessionActionOrigin: { v: 1 as const, caller: { kind: 'session' as const,
                    sessionId: 'session', starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'turn',
                    callerPermissionMode: null, requestId: 'request' },
                sessionActionSource: { machineId: 'machine', installationId: 'installation' },
            };
            for (const admit of [isOriginalAccountExecutionAction, isOriginalTerminalExecutionAction]) {
                expect(admit(actionId)).toBe(false);
                expect(admit(actionId, { sessionActionOrigin: origin.sessionActionOrigin })).toBe(false);
                expect(admit(actionId, { sessionActionSource: origin.sessionActionSource })).toBe(false);
                expect(admit(actionId, origin)).toBe(true);
            }
        },
    );

    it('admits the Machine repository resolver without manufacturing a Session origin', () => {
        // The QA terminal bearer authenticated ordinary reads, but the loaded
        // server's narrower allowlist refused this catalog-owned Machine Action.
        expect(isOriginalTerminalExecutionAction('scm.hostingRepository.resolveAddress')).toBe(true);
    });

    it.each([
        'action.spec.search', 'action.spec.get',
        'projects.sources.list', 'projects.sources.read', 'projects.sources.create',
        'projects.sources.update', 'projects.sources.delete',
        'projects.list', 'projects.workspace.update', 'projects.workspace.forget',
        'projects.visibility.set', 'projects.context.update',
        'projects.prepare', 'projects.script.run', 'projects.compute.exec',
        'widgets.area.layout.create', 'widgets.area.layout.rename',
        'artifact.access.grants.list',
    ])('admits catalog-authorized paired terminal Account Action %s', actionId => {
        expect(isOriginalTerminalExecutionAction(actionId)).toBe(true);
    });

    it('classifies plugin-provenance-only roots for Account execution without admitting paired terminals', () => {
        expect(isOriginalAccountExecutionAction('automation.conversation.targets.list')).toBe(true);
        expect(isOriginalAccountExecutionAction('scm.reviewWorkspace.materializePrepared')).toBe(true);
        expect(isOriginalTerminalExecutionAction('automation.conversation.targets.list')).toBe(false);
        expect(isOriginalTerminalExecutionAction('scm.reviewWorkspace.materializePrepared')).toBe(false);
    });
});
