import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/mini';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { Machine } from '@/api/types';
import { logger } from '@/ui/logger';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type MachineKeyRefusal = Readonly<{ error: string; errorCode: string; details?: Readonly<{ reason: string }> }>;

function readMachineKeyRefusal(cause: unknown): MachineKeyRefusal {
  if (cause instanceof PairingContentRelinkRequiredError) return { error: cause.message, errorCode: cause.code };
  if (cause instanceof AccountRecipientKeyUnavailableError && cause.reason === 'encryption_setup_required') {
    return { error: `Finish encryption setup on a signed-in device, or use your recovery key with \`${readCliToolName()} auth recovery-key login\`.`,
      errorCode: cause.code, details: { reason: cause.reason } };
  }
  return { error: `Happier on ${hostname()} could not confirm its secure connection. Pair this computer again from a signed-in device.`,
    errorCode: RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED };
}

/** Remote calls stay closed until this computer confirms its Machine key. */
export class MachineKeyUnconfirmedError extends Error {
  readonly code = RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED;
  readonly refusal: MachineKeyRefusal;

  constructor(options?: ErrorOptions) {
    const refusal = readMachineKeyRefusal(options?.cause);
    super(refusal.error, options);
    this.name = 'MachineKeyUnconfirmedError';
    this.refusal = refusal;
  }
}

const InstalledMachineKeysSchema = z.object({ v: z.literal(1), keys: z.record(z.string(), z.string()),
  next: z.optional(z.record(z.string(), z.string())) });
type LoadMachine = (options?: Readonly<{ signal?: AbortSignal }>) => Promise<Machine | null>;
type RecordScope = Readonly<{ activeServerDir: string; accountId: string; machineId: string }>;

function fingerprint(key: Uint8Array): string {
  return createHash('sha256').update('happier:installed-machine-key:v1\0').update(key).digest('hex');
}

/** This computer's own record of the Machine key it uses, per Account and Machine of one Home profile. */
function createInstalledMachineKeyRecord(input: RecordScope) {
  const path = join(input.activeServerDir, 'installed-machine-keys.json');
  const entry = JSON.stringify([input.accountId, input.machineId]);
  const readAll = async (): Promise<z.infer<typeof InstalledMachineKeysSchema>> => {
    let raw: string;
    try { raw = await readFile(path, 'utf8'); } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { v: 1, keys: {} };
      throw error;
    }
    try { return InstalledMachineKeysSchema.parse(JSON.parse(raw)); } catch {
      logger.warnLocalFile('[API MACHINE] The installed Machine key record is unreadable and will be written again', { path });
      return { v: 1, keys: {} };
    }
  };
  return {
    read: async () => {
      const { keys, next } = await readAll();
      return { current: keys[entry], next: next?.[entry] };
    },
    write: async (key: Uint8Array) => {
      const { keys, next: { [entry]: _settled, ...next } = {} } = await readAll();
      await writeJsonAtomic(path, { v: 1, keys: { ...keys, [entry]: fingerprint(key) }, ...(Object.keys(next).length > 0 ? { next } : {}) });
    },
    propose: async (key: Uint8Array) => {
      const all = await readAll();
      await writeJsonAtomic(path, { ...all, next: { ...all.next, [entry]: fingerprint(key) } });
    },
  };
}

/** A new Machine's key is on record before the Home first sees it. */
export async function recordInstalledMachineKey(input: RecordScope & Readonly<{ key: Uint8Array }>): Promise<void> {
  await createInstalledMachineKeyRecord(input).write(input.key);
}

/** The incumbent stays valid while a locally made replacement waits for confirmation. */
export async function proposeInstalledMachineKey(input: RecordScope & Readonly<{ key: Uint8Array }>): Promise<void> {
  await createInstalledMachineKeyRecord(input).propose(input.key);
}

/**
 * The installed daemon recognises its recorded key or the locally held Account key used in 0.2.
 * Any other key has to be replaced with a key this computer made before the daemon can use the row.
 */
export function createInstalledMachineKeyAdmission(input: RecordScope & Readonly<{
  isOwnAccountKey: (machine: Exclude<Machine, { encryptionMode: 'plain' }>) => boolean;
  replaceKey: (propose: (key: Uint8Array) => Promise<void>) => Promise<Machine>;
}>): Readonly<{ admit: (machine: Machine) => Promise<Machine>; admitLoaded: (load: LoadMachine) => LoadMachine }> {
  const record = createInstalledMachineKeyRecord(input);
  let replacement: Promise<Machine> | null = null;
  const admit = async (machine: Machine): Promise<Machine> => {
    // This computer's own row belongs to its stored sign-in; only then did the reader check the Account's mode.
    if (machine.access && machine.access.custodian.accountId !== input.accountId) throw new MachineKeyUnconfirmedError();
    if (machine.encryptionMode === 'plain') {
      // Account admission has verified the off transition. The next enable has a new Machine key.
      replacement = null;
      return machine;
    }
    const { current, next } = await record.read();
    const key = fingerprint(machine.encryptionKey);
    if (key === current) return machine;
    if (key === next || (current === undefined && input.isOwnAccountKey(machine))) {
      await record.write(machine.encryptionKey);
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
    const pending = input.replaceKey(record.propose).then(async replaced => {
      if (replaced.encryptionMode !== 'plain') {
        const proposed = await record.read();
        const key = fingerprint(replaced.encryptionKey);
        if (proposed.current === key) return replaced;
        if (proposed.next !== key) throw new MachineKeyUnconfirmedError();
        await record.write(replaced.encryptionKey);
      }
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
