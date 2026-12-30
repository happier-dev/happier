import { expect, it } from 'vitest';
import { resolveEffectiveInputFields, seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { MachineRecipeV1Schema, resolveMachineRecipeStepInputsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { BACKUP_RECEIVER_RECIPE } from './backupReceiver.js';

it('asks every input as its own field, never as a JSON object, and starts from the usual login and service', () => {
  const recipe = MachineRecipeV1Schema.parse({ id: 'backup-receiver', ...BACKUP_RECEIVER_RECIPE });
  const inputHints = normalizePluginActionInputHintsV2(recipe.inputHints, recipe.inputSchema);
  const seeded = seedInputByFieldHints({ inputHints }, {});
  expect(seeded).toEqual({ username: 'happier-backup', sshServiceUnit: 'ssh.service' });
  const fields = resolveEffectiveInputFields({ inputHints }, seeded);
  expect(fields.map(field => field.path)).toEqual(['endpoint.host', 'endpoint.port', 'chrootPath', 'repositoryPath', 'senderPublicKey',
    'connection.host', 'connection.address', 'administrator.username', 'administrator.host', 'administrator.address',
    'username', 'sshServiceUnit', 'previousSenderPublicKey']);
  expect(fields.every(field => field.widget !== 'json')).toBe(true);
  // The address is optional as a whole; one half of it asks for the other.
  expect(fields.filter(field => field.path.startsWith('endpoint.') && field.required)).toEqual([]);
  expect(resolveEffectiveInputFields({ inputHints }, { endpoint: { host: '100.64.0.12' } })
    .find(field => field.path === 'endpoint.port')?.required).toBe(true);
});

it('requires effective receiver restrictions on apply and preserves only administrator policy on removal', () => {
  const recipe = MachineRecipeV1Schema.parse({ id: 'backup-receiver', ...BACKUP_RECEIVER_RECIPE });
  const inputs = { username: 'receiver', chrootPath: '/srv/receiver', repositoryPath: '/srv/receiver/repository',
    senderPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
    connection: { host: 'probe', address: '192.0.2.1' },
    administrator: { username: 'operator', host: 'probe', address: '192.0.2.2' }, sshServiceUnit: 'ssh.service' };
  const policyStep = recipe.steps.find(step => step.id === 'receiver-ssh-policy');
  const removalStep = recipe.removeSteps?.find(step => step.id === 'receiver-ssh-policy');
  if (!policyStep || !removalStep) throw new Error('Missing receiver SSH policy');
  const policy = resolveMachineRecipeStepInputsV1(policyStep, inputs);
  const removal = resolveMachineRecipeStepInputsV1(removalStep, inputs);
  const admin = { user: 'operator', host: 'probe', address: '192.0.2.2' };
  expect(policy).toMatchObject({ validate: { kind: 'sshd', contexts: [
    { user: 'receiver', expected: { chrootdirectory: '/srv/receiver', forcecommand: 'internal-sftp', authenticationmethods: 'publickey',
      pubkeyauthentication: 'yes', passwordauthentication: 'no', kbdinteractiveauthentication: 'no', disableforwarding: 'yes',
      permittty: 'no', permittunnel: 'no', permituserrc: 'no', authorizedkeysfile: '/etc/ssh/happier-backup-keys/receiver' } }, admin,
  ] } });
  expect(removal).toMatchObject({ state: 'absent', validate: { kind: 'sshd', contexts: [admin] }, probe: { kind: 'sshd', contexts: [admin] } });
});
