import * as React from 'react';

import { cloudComputerDisclosure } from '@/components/sessions/new/components/machineSelection/cloudComputerOffers';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { NewSessionScreenModel } from '../hooks/newSessionScreenModelTypes';
import { OutcomeRow } from './SessionIsolationOutcomeLine';

/**
 * A composer that starts a new cloud computer of the Home says who can read it before the start: a saved or remembered
 * choice never passes the machine picker, which says the same under its cloud computers. Any other place says nothing.
 */
export function CloudComputerStartNote(props: Readonly<{
  isolation: Pick<NonNullable<NewSessionScreenModel['sessionIsolation']>, 'serverId' | 'placementPreset' | 'agentEnvironment'> | undefined;
}>): React.ReactElement | null {
  const { isolation } = props;
  // An Agent's own cloud runs the work there, whatever computer the draft still holds.
  const presetId = isolation?.agentEnvironment ? '' : isolation?.placementPreset?.presetId ?? '';
  const serverId = presetId ? isolation?.serverId ?? '' : '';
  const { state: { value: preset } } = useMachinePreset(serverId, presetId);
  if (preset?.funding?.kind !== 'home') return null;
  return <OutcomeRow testID="new-session-cloud-computer-note" glyph="info" link={null}
    text={cloudComputerDisclosure({ home: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId),
      encrypted: preset.contentEncryptionMode === 'e2ee', place: 'composer' })} />;
}
