import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';

import {
    admitTeamCredentialSelection, describeTeamCredentialSelectionConsequence, projectTeamCredentialSelectionConsequence,
} from './teamCredentialSelection';

const modal = vi.hoisted(() => ({ confirm: vi.fn(async () => true), alert: vi.fn() }));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: modal }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const selection = Object.freeze({ resourceId: 'resource-1', modelId: 'model-1' });
const VISIBILITY = 'teams.credentials.usePolicy.visibilityNote';
const OWNER = 'teams.credentials.directUse.ownerVisibility';
const OTHERS_TOO = 'teams.credentials.directUse.sharedUserVisibility';

function resource(sessionUsePolicy: 'personal_allowed' | 'team_context_required' | 'team_visibility_required') {
    return TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Shared provider' }, recipientEnvelope: null }, resourceRevision: 4,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
        directMaterialState: 'never_delivered', sessionUsePolicy, providerModels: [], connectedServiceSelections: [],
        sourcePresentation: { kind: 'provider', provider: { identity: { pluginId: 'provider.test', localId: 'shared' }, definitionRevision: 1 } },
    });
}

describe('choosing a Team shared account', () => {
    beforeEach(() => { modal.confirm.mockClear(); modal.alert.mockClear(); });

    it.each([
        ['personal_allowed', 'brokered', undefined, null],
        ['team_context_required', 'brokered', undefined, null],
        ['team_visibility_required', 'brokered', undefined, VISIBILITY],
        ['personal_allowed', 'direct', 'owner', OWNER],
        ['personal_allowed', 'direct', undefined, OTHERS_TOO],
        ['team_visibility_required', 'direct', 'owner', `${VISIBILITY} ${OWNER}`],
    ] as const)('says beside the choice what it means (%s, %s, %s)', (policy, deliveryMode, readers, text) => {
        expect(describeTeamCredentialSelectionConsequence(
            projectTeamCredentialSelectionConsequence(resource(policy), deliveryMode, readers), key => key)).toBe(text);
    });

    it.each(['brokered', 'direct'] as const)('takes a %s choice at once, without a dialog, and hands on the visibility it needs', (deliveryMode) => {
        const admitted = admitTeamCredentialSelection({
            resource: resource('team_visibility_required'), deliveryMode, selection, isCurrent: () => true });
        expect(admitted?.selection).toBe(selection);
        expect(admitted?.consequence.visibilityRequirement).toBe('team_visibility_required');
        expect(modal.confirm).not.toHaveBeenCalled();
        expect(modal.alert).not.toHaveBeenCalled();
    });

    it.each(['changed', 'gone'] as const)('says so when the account %s while the person was choosing', (what) => {
        expect(admitTeamCredentialSelection({
            resource: what === 'gone' ? undefined : resource('personal_allowed'),
            deliveryMode: 'direct', selection, isCurrent: () => false,
        })).toBeNull();
        expect(modal.alert).toHaveBeenCalledWith('common.error', 'teams.credentials.edit.conflict');
    });
});
