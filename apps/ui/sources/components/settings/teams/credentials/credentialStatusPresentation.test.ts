import { describe, expect, it } from 'vitest';

import { teamCredentialDisplayNameFixture, teamCredentialResourceFixture } from '@/dev/testkit';
import { t } from '@/text';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';

import { teamCredentialStatusPresentation } from './credentialStatusPresentation';
import { resourceAdministrationSummaryLines } from './teamCredentialPresentation';

const NOT_CUSTODIAN = {
  updateBrokerPlacement: false,
  narrowDisclosure: false,
  refreshDirectMaterial: false,
} as const;

function recipientEntry(recoveryAction: 'select_broker' | 'retry') {
  return TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: 'resource-1',
    teamId: 'team-1',
    displayName: teamCredentialDisplayNameFixture('Shared Claude'),
    resourceRevision: 1,
    sourcePresentation: teamCredentialResourceFixture().sourcePresentation,
    readiness: { kind: 'broker_unavailable' },
    recoveryAction,
    mayBroker: true,
    mayReceiveDirect: false,
    directMaterialState: 'never_delivered',
    sessionUsePolicy: 'personal_allowed',
    providerModels: [],
    connectedServiceSelections: [],
  });
}

describe('teamCredentialStatusPresentation', () => {
  it('gives the broker choice only to the source owner and tells everyone else whom to ask', () => {
    const owner = teamCredentialStatusPresentation(
      teamCredentialResourceFixture({
        readiness: { kind: 'broker_unavailable' },
        recoveryAction: 'select_broker',
        brokerPlacement: { kind: 'machine', machineId: 'offline-machine' },
      }),
    );
    const manager = teamCredentialStatusPresentation(
      teamCredentialResourceFixture({
        readiness: { kind: 'broker_unavailable' },
        recoveryAction: 'select_broker',
        sourceOwnerDisplayName: 'Rina Okafor',
        capabilities: NOT_CUSTODIAN,
      }),
    );
    const member = teamCredentialStatusPresentation(
      recipientEntry('select_broker'),
    );

    // Providers round4 L4: one broker repair instruction, selected by the existing capability owner.
    expect(owner.cause).toBe(t('teams.credentials.recovery.brokerUnavailableOwner'));
    expect(manager.cause).toBe(t('teams.credentials.recovery.brokerUnavailableNamed', { name: 'Rina Okafor' }));
    expect(member.cause).toBe(t('teams.credentials.recovery.brokerUnavailableMember'));

    expect(owner.recovery?.destination).toBe('broker_selection');
    expect(owner.handoff).toBeNull();
    // The administration projection names the source owner; a recipient catalog row does not.
    expect(manager.recovery).toBeNull();
    expect(manager.handoff).toBeNull();
    expect(member.recovery).toBeNull();
    expect(member.handoff).toBeNull();
  });

  it('tells the owner to choose a changed connection again and everyone else who changed it', () => {
    const changed = { readiness: { kind: 'source_unavailable', reason: 'shared_connection_changed' }, recoveryAction: 'source_owner_action' } as const;
    const owner = teamCredentialStatusPresentation(teamCredentialResourceFixture(changed));
    expect(owner).toMatchObject({ cause: 'This connection was changed. Choose it again to share the new version.', handoff: null,
      recovery: { destination: 'resource_settings' } });
    const manager = teamCredentialStatusPresentation(teamCredentialResourceFixture({ ...changed,
      sourceOwnerDisplayName: 'Rina Okafor', capabilities: NOT_CUSTODIAN }));
    expect(manager).toEqual({ cause: 'Rina Okafor changed this shared connection. Ask them to share it again.', handoff: null, recovery: null });
    const member = teamCredentialStatusPresentation({ ...recipientEntry('retry'), ...changed });
    expect(member).toEqual({ cause: 'This connection was changed. Ask the person who shared this to share it again.', handoff: null, recovery: null });
  });

  it('sends the owner of a connection that is turned off to it and tells everyone else whom to ask', () => {
    const off = { readiness: { kind: 'source_unavailable', reason: 'shared_connection_off' }, recoveryAction: 'source_owner_action' } as const;
    expect(teamCredentialStatusPresentation(teamCredentialResourceFixture(off))).toMatchObject({
      cause: 'This shared connection is turned off. Turn it on so your Team can use it.', handoff: null, recovery: { destination: 'provider_connection' } });
    expect(teamCredentialStatusPresentation({ ...recipientEntry('retry'), ...off, sourceOwnerDisplayName: 'Rina Okafor' })).toEqual({
      cause: 'This shared connection is turned off. Ask Rina Okafor to turn it on.', handoff: null, recovery: null });
  });

  it('tells somebody who still waits for the value that they can’t use it and who has to share it', () => {
    const waiting = { ...recipientEntry('retry'), readiness: { kind: 'source_unavailable', reason: 'share_again_required' },
      recoveryAction: 'source_owner_action', mayReceiveDirect: true, sourceOwnerDisplayName: 'Rina Okafor' } as const;
    expect(teamCredentialStatusPresentation(waiting)).toEqual({
      cause: 'You can’t use this right now.', handoff: 'Ask Rina Okafor to share it again.', recovery: null });
    // Once they hold the value, the same reason means the share itself stopped for the Team.
    expect(teamCredentialStatusPresentation({ ...waiting, directMaterialState: 'current' }).cause).toBe('Your Team can’t use this right now.');
  });

  it('keeps a repair anyone can make as the viewer’s own action', () => {
    const member = teamCredentialStatusPresentation(recipientEntry('retry'));
    expect(member.recovery?.destination).toBe('retry');
    expect(member.handoff).toBeNull();
  });

  it('carries the same role rule into the Shared credentials list row', () => {
    const ownerLines = resourceAdministrationSummaryLines(
      teamCredentialResourceFixture({
        readiness: { kind: 'broker_unavailable' },
        recoveryAction: 'select_broker',
        brokerPlacement: { kind: 'machine', machineId: 'offline-machine' },
      }),
    );
    const memberLines = resourceAdministrationSummaryLines(
      recipientEntry('select_broker'),
    );
    const unsetPlacement = resourceAdministrationSummaryLines(teamCredentialResourceFixture({
      readiness: { kind: 'broker_unavailable' }, recoveryAction: 'select_broker', brokerPlacement: null,
    }));
    expect(unsetPlacement).toContain('No machine has been chosen for this credential.');
    expect(ownerLines).not.toContain(
      t('teams.credentials.recovery.ownerHandoff'),
    );
    expect(memberLines).toContain(t('teams.credentials.recovery.brokerUnavailableMember'));
  });
});
