import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { TriggerArmCustodyRow } from './TriggerArmCustodyRow';

type Custody = React.ComponentProps<typeof TriggerArmCustodyRow>['hostedWorkflowCustody'];
const custodyChoice = (patch: Partial<Custody>): Custody => ({
  choice: 'on', saving: false, saveFailed: false, change: async () => true, retry: () => {}, ...patch,
});

const SELF_HOSTED = 'https://home.example.test';
const personalPreset = {
  kind: 'preset',
  accountId: 'me',
  presetOwnerAccountId: 'me',
} as const;

async function renderRowText(
  placement: React.ComponentProps<typeof TriggerArmCustodyRow>['placement'],
  homeServerUrl = HAPPIER_CLOUD_ORIGIN,
  custody: Partial<Custody> = {},
): Promise<string> {
  const screen = await renderScreen(
    <TriggerArmCustodyRow
      testID="custody"
      placement={placement}
      homeServerUrl={homeServerUrl}
      hostedWorkflowCustody={custodyChoice(custody)}
    />,
  );
  return screen.getTextContent();
}

afterEach(async () => {
  await standardCleanup();
});

describe('unattended custody row', () => {
  it.each([
    [
      'your own controller',
      { ...personalPreset, controllerAccountId: 'me' },
      'ownComputers',
      'ownComputersDescription',
    ],
    [
      'a Team controller',
      {
        ...personalPreset,
        presetOwnerAccountId: 'team-owner',
        controllerAccountId: 'team-owner',
      },
      'teamComputer',
      'refusals.presetManagedByOtherMember',
    ],
    [
      'a preset whose controller the save has yet to classify',
      { kind: 'device' },
      'presetComputer',
      'presetComputerDescription',
    ],
    [
      'a personal preset without a controller, before the save',
      personalPreset,
      'optIn.allowed',
      'heldByHappierDescription',
    ],
    [
      'a scheduled Data View',
      { kind: 'scheduled-data-view' },
      'heldByHappier',
      'heldByHappierDescription',
    ],
  ] as const)(
    'states the custody Home admits for %s',
    async (_name, placement, value, description) => {
      const text = await renderRowText(placement);
      expect(text).toContain(t(`workflows.triggers.custody.${value}`));
      expect(text).toContain(t(`workflows.triggers.custody.${description}`));
      // Nothing starts on another member's computer, and nothing is held before the save, so the row promises nothing there.
      const armed = expect(text);
      (value === 'teamComputer' || value === 'optIn.allowed' ? armed.not : armed).toContain(t('workflows.triggers.custody.armedState'));
    },
  );

  it('names the self-hosted Home, not Happier, as the holder on a self-hosted Home', async () => {
    for (const placement of [
      personalPreset,
      { kind: 'scheduled-data-view' },
    ] as const) {
      const text = await renderRowText(placement, SELF_HOSTED);
      expect(text).toContain(t(`workflows.triggers.custody.${placement === personalPreset ? 'optIn.allowed' : 'heldByThisHome'}`));
      expect(text).toContain(
        t('workflows.triggers.custody.heldByThisHomeDescription'),
      );
      expect(text).not.toContain(t('workflows.triggers.custody.heldByHappier'));
    }
  });

  it.each([
    ['off', 'offDescription'],
    ['loading', 'checking'],
    ['unreadable', 'unreadableValue'],
  ] as const)('never says Happier holds a workflow while the person’s choice is %s', async (choice, shown) => {
    const text = await renderRowText(personalPreset, HAPPIER_CLOUD_ORIGIN, { choice });
    expect(text).toContain(t(`workflows.triggers.custody.optIn.${shown}`));
    expect(text).not.toContain(t('workflows.triggers.custody.heldByHappier'));
    expect(text).not.toContain(t('workflows.triggers.custody.armedState'));
  });

  it('asks nothing for a scheduled delivery, which carries its own consent', async () => {
    const text = await renderRowText({ kind: 'scheduled-data-view' }, HAPPIER_CLOUD_ORIGIN, { choice: 'off' });
    expect(text).toContain(t('workflows.triggers.custody.heldByHappier'));
  });

  it('retries a choice it could not read without changing it', async () => {
    const retry = vi.fn();
    const change = vi.fn(async () => true);
    const screen = await renderScreen(<TriggerArmCustodyRow testID="custody" placement={personalPreset}
      homeServerUrl={HAPPIER_CLOUD_ORIGIN} hostedWorkflowCustody={custodyChoice({ choice: 'unreadable', retry, change })} />);
    await screen.pressByTestIdAsync('custody-retry');
    expect(retry).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ['a Controller Pool', { kind: 'controller-pool' }],
    ['a direct Machine', { kind: 'direct-machine' }],
    [
      'an unmanaged Team preset',
      { ...personalPreset, presetOwnerAccountId: 'team-owner' },
    ],
  ] as const)(
    'offers no unattended custody for %s',
    async (_name, placement) => {
      expect(await renderRowText(placement)).not.toContain(
        t('workflows.triggers.custody.rowTitle'),
      );
    },
  );
});
