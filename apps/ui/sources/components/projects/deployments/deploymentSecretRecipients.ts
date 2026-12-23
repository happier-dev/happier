import type { DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** Other people's computers in one phrase, grouped by person; null when every computer is the person's own. */
function nameOtherRecipients(recipients: readonly DeploymentSecretRecipientV1[], machineNames: Readonly<Record<string, string>>) {
  const people = new Map<string, { person: string; machines: string[]; unnamed: number }>();
  let hidden = 0;
  for (const { machineId, owner } of recipients) {
    if (owner === 'you') continue;
    const machine = machineNames[machineId];
    const person = owner?.displayName.trim() ?? '';
    if (owner === null || !machine && !person) { hidden += 1; continue; }
    const entry = people.get(owner.accountId) ?? { person, machines: [], unnamed: 0 };
    people.set(owner.accountId, entry);
    if (machine) entry.machines.push(machine); else entry.unnamed += 1;
  }
  const parts = [...people.values()].flatMap(({ person, machines, unnamed }) => [
    ...(machines.length === 0 ? [] : [person
      ? t('projects.deployments.editors.secretRecipientNamed', { machine: machines.join(', '), owner: person }) : machines.join(', ')]),
    ...(unnamed === 0 ? [] : [t('projects.deployments.editors.secretRecipientOf', { owner: person, count: unnamed })]),
  ]);
  if (hidden > 0) parts.push(t('projects.deployments.editors.secretRecipientHidden', { count: hidden }));
  return parts.length === 0 ? null
    : { recipients: joinList(parts), ...(hidden === 0 ? {} : { last: hidden === 1 ? 'hidden' as const : 'hiddenMany' as const }) };
}

/** Which other people's computers a save sent secrets to; null when it reached none. */
export function describeSecretsSent(recipients: readonly DeploymentSecretRecipientV1[], machineNames: Readonly<Record<string, string>>): string | null {
  const others = nameOtherRecipients(recipients, machineNames);
  return others && t('projects.deployments.editors.secretsSentTo', others);
}
