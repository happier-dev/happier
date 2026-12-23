import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/mini';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { Machine } from '@/api/types';
import { logger } from '@/ui/logger';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

/** The one refusal while this computer's Machine key is not confirmed. Its sentence names the computer and the step. */
export class MachineKeyUnconfirmedError extends Error {
  readonly code = RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED;

  constructor(options?: ErrorOptions) {
    super(`Happier on ${hostname()} lost its secure connection. Restart Happier there to connect again.`, options);
    this.name = 'MachineKeyUnconfirmedError';
  }
}

const InstalledMachineKeysSchema = z.object({ v: z.literal(1), keys: z.record(z.string(), z.string()) });
type LoadMachine = (options?: Readonly<{ signal?: AbortSignal }>) => Promise<Machine | null>;

function fingerprint(key: Uint8Array): string {
  return createHash('sha256').update('happier:installed-machine-key:v1\0').update(key).digest('hex');
}

/** This computer's own record of the Machine key it uses, per Account and Machine of one Home profile. */
function createInstalledMachineKeyRecord(input: Readonly<{ activeServerDir: string; accountId: string; machineId: string }>) {
  const path = join(input.activeServerDir, 'installed-machine-keys.json');
  const entry = JSON.stringify([input.accountId, input.machineId]);
  const readAll = async (): Promise<Record<string, string>> => {
    let raw: string;
    try { raw = await readFile(path, 'utf8'); } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
      throw error;
    }
    try { return InstalledMachineKeysSchema.parse(JSON.parse(raw)).keys; } catch {
      logger.warnLocalFile('[API MACHINE] The installed Machine key record is unreadable and will be written again', { path });
      return {};
    }
  };
  return {
    read: async () => (await readAll())[entry],
    write: async (key: Uint8Array) => { await writeJsonAtomic(path, { v: 1, keys: { ...await readAll(), [entry]: fingerprint(key) } }); },
  };
}

/** A new Machine's key is on record before the Home first sees it. */
export async function recordInstalledMachineKey(input: Readonly<{
  activeServerDir: string; accountId: string; machineId: string; key: Uint8Array;
}>): Promise<void> {
  await createInstalledMachineKeyRecord(input).write(input.key);
}

/**
 * The installed daemon works only under the Machine key on its own record. A row with another key gets one new key
 * from this computer; until that is done, and if the row changes again afterwards, the content stays closed.
 */
export function createInstalledMachineKeyAdmission(input: Readonly<{
  activeServerDir: string;
  accountId: string;
  machineId: string;
  replaceKey: () => Promise<Machine>;
}>): Readonly<{ admit: (machine: Machine) => Promise<Machine>; admitLoaded: (load: LoadMachine) => LoadMachine }> {
  const record = createInstalledMachineKeyRecord(input);
  let replacement: Promise<Machine> | null = null;
  const admit = async (machine: Machine): Promise<Machine> => {
    // This computer's own row belongs to its stored sign-in; only then did the reader check the Account's mode.
    if (machine.access && machine.access.custodian.accountId !== input.accountId) throw new MachineKeyUnconfirmedError();
    if (machine.encryptionMode !== 'e2ee') return machine;
    const recorded = await record.read();
    if (recorded === fingerprint(machine.encryptionKey)) return machine;
    if (recorded === undefined) {
      // The key this computer already uses, once it opened this computer's own content.
      if (machine.metadata !== null) await record.write(machine.encryptionKey);
      return machine;
    }
    if (replacement) {
      const replaced = await replacement.catch((error: unknown) => { throw new MachineKeyUnconfirmedError({ cause: error }); });
      // A row read before the replacement; the current one is already here.
      if (machine.metadataVersion < replaced.metadataVersion) return replaced;
      logger.warnLocalFile('[API MACHINE] The Machine key changed again; remote calls stay closed', {
        code: RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED, machineId: input.machineId });
      throw new MachineKeyUnconfirmedError();
    }
    const pending = input.replaceKey().then(async replaced => {
      if (replaced.encryptionMode === 'e2ee') await record.write(replaced.encryptionKey);
      return replaced;
    });
    replacement = pending;
    try {
      const replaced = await pending;
      logger.warnLocalFile('[API MACHINE] This computer replaced its Machine key', { machineId: input.machineId });
      return replaced;
    } catch (error) {
      // An unreachable Home made no change, so a later read may try again.
      if (classifyServerEndpointError(error).retryable) {
        if (replacement === pending) replacement = null;
        throw error;
      }
      throw new MachineKeyUnconfirmedError({ cause: error });
    }
  };
  return { admit, admitLoaded: load => async options => {
    const machine = await load(options);
    return machine && await admit(machine);
  } };
}
