import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { TriggerArmCustodyRow } from './TriggerArmCustodyRow';

const SELF_HOSTED = 'https://home.example.test';
const personalPreset = {
  kind: 'preset',
  accountId: 'me',
  presetOwnerAccountId: 'me',
} as const;

async function renderRowText(
  placement: React.ComponentProps<typeof TriggerArmCustodyRow>['placement'],
  homeServerUrl = HAPPIER_CLOUD_ORIGIN,
): Promise<string> {
  const screen = await renderScreen(
    <TriggerArmCustodyRow
      testID="custody"
      placement={placement}
      homeServerUrl={homeServerUrl}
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
      'teamComputerDescription',
    ],
    [
      'a preset whose controller the save has yet to classify',
      { kind: 'device' },
      'presetComputer',
      'presetComputerDescription',
    ],
    [
      'a personal preset without a controller',
      personalPreset,
      'heldByHappier',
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
      expect(text).toContain(t('workflows.triggers.custody.armedState'));
    },
  );

  it('names the self-hosted Home, not Happier, as the holder on a self-hosted Home', async () => {
    for (const placement of [
      personalPreset,
      { kind: 'scheduled-data-view' },
    ] as const) {
      const text = await renderRowText(placement, SELF_HOSTED);
      expect(text).toContain(t('workflows.triggers.custody.heldByThisHome'));
      expect(text).toContain(
        t('workflows.triggers.custody.heldByThisHomeDescription'),
      );
      expect(text).not.toContain(t('workflows.triggers.custody.heldByHappier'));
    }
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
