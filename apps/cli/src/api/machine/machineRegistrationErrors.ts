import { MACHINE_REGISTRATION_LIMIT_REACHED, MACHINE_REGISTRATION_SIGN_IN_CONFLICT, MACHINE_REGISTRATION_SIGN_IN_REQUIRED, MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE } from '@happier-dev/protocol/machines/identity/machineSignInReasons';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** The way out when this computer can't be paired again as the Machine it was. */
const machineStartOverMessage = () => `To add this computer as a new Machine, run \`${readCliToolName()} auth logout\`, then \`${readCliToolName()} auth login\`.`;

/** What a person reads wherever this computer's Machine is refused for its stored sign-in. */
export const machinePairAgainMessage = () => `This Machine needs to be paired again. Run \`${readCliToolName()} auth login --force --keep-machine-id\` and pair from the same Account.`
    + ` ${machineStartOverMessage()}`;

export class MachineSignInRePairRequiredError extends Error {
    readonly code: typeof MACHINE_REGISTRATION_SIGN_IN_REQUIRED | typeof MACHINE_REGISTRATION_SIGN_IN_CONFLICT;

    constructor(code: MachineSignInRePairRequiredError['code'] = MACHINE_REGISTRATION_SIGN_IN_REQUIRED) {
        super(machinePairAgainMessage());
        this.code = code;
        this.name = 'MachineSignInRePairRequiredError';
    }
}

export class MachineSignInRePairUnavailableError extends Error {
    readonly code = MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE;

    constructor(detail: string) {
        super(`${MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE}: ${detail} ${machineStartOverMessage()}`);
        this.name = 'MachineSignInRePairUnavailableError';
    }
}

export const MACHINE_INSTALLATION_BINDING_INVALID = 'machine_installation_binding_invalid';

/** Registration rejected the proof for this new Machine before binding its sign-in. */
export class MachineInstallationBindingInvalidError extends Error {
    readonly code = MACHINE_INSTALLATION_BINDING_INVALID;

    constructor() {
        super('The Home refused this computer’s signed pairing. Sign in again with the current recovery key.');
        this.name = 'MachineInstallationBindingInvalidError';
    }
}

/** The Home's limit on connected Machines is reached, so this computer has no place until another one is freed. */
export class MachineLimitReachedError extends Error {
    readonly code = MACHINE_REGISTRATION_LIMIT_REACHED;
    readonly response = { status: 403 } as const;

    constructor(limit: number | null) {
        super(`${limit === null ? 'This Account has no place left for another Machine on this Home.'
            : `This Home allows this Account ${limit} connected Machines, and no place is left.`}`
            + ` Open Machines → Details → Remove machine in the signed-in Happier app, then run \`${readCliToolName()} auth login\` again on this computer.`);
        this.name = 'MachineLimitReachedError';
    }
}

export function isMachineLimitReachedError(error: unknown): error is MachineLimitReachedError {
    return error instanceof Error && error.name === 'MachineLimitReachedError'
        && 'code' in error && error.code === MACHINE_REGISTRATION_LIMIT_REACHED;
}

/** The Home's refusal to register this computer, whose own message names the next step. */
export function readMachineRegistrationRefusal(error: unknown): Readonly<{ code: string; message: string }> | null {
    return isMachineSignInRefusedError(error) || isMachineLimitReachedError(error)
        ? { code: String(error.code), message: error.message } : null;
}

export class MachineIdConflictError extends Error {
    readonly machineId: string;

    constructor(machineId: string) {
        super(`Machine id conflict: ${machineId} is already registered to a different account on this server`);
        this.name = 'MachineIdConflictError';
        this.machineId = machineId;
    }
}

export class MachineRevokedError extends Error {
    readonly machineId: string;

    constructor(machineId: string) {
        super(`Machine revoked: ${machineId} is no longer valid on this server and must be rotated`);
        this.name = 'MachineRevokedError';
        this.machineId = machineId;
    }
}

export class MachineReplacedError extends Error {
    readonly machineId: string;
    readonly replacementMachineId: string;

    constructor(machineId: string, replacementMachineId: string, readonly manuallyReplaced = false) {
        super(`Machine replaced: ${machineId} was replaced by ${replacementMachineId}`);
        this.name = 'MachineReplacedError';
        this.machineId = machineId;
        this.replacementMachineId = replacementMachineId;
    }
}

export class MachineContentPublicKeyMismatchError extends Error {
    readonly machineId: string;
    readonly reason: string;

    constructor(machineId: string, reason: string) {
        super(
            `Machine registration rejected by server (reason=${reason}). ` +
                'This usually means your local encryption key does not match your current account credentials. ' +
                `Try \`${readCliToolName()} auth logout\` then \`${readCliToolName()} auth login\`.`,
        );
        this.name = 'MachineContentPublicKeyMismatchError';
        this.machineId = machineId;
        this.reason = reason;
    }
}

function hasMachineId(error: unknown): error is { machineId: string } {
    return !!error && typeof error === 'object' && typeof (error as { machineId?: unknown }).machineId === 'string';
}

export function isMachineSignInRePairRequiredError(error: unknown): error is MachineSignInRePairRequiredError {
    return error instanceof Error && error.name === 'MachineSignInRePairRequiredError'
        && 'code' in error && (error.code === MACHINE_REGISTRATION_SIGN_IN_REQUIRED || error.code === MACHINE_REGISTRATION_SIGN_IN_CONFLICT);
}

/** The Home or this computer refused the sign-in for its Machine, so nothing was registered with it. */
export function isMachineSignInRefusedError(error: unknown): error is MachineSignInRePairRequiredError | MachineSignInRePairUnavailableError | MachineInstallationBindingInvalidError {
    return isMachineSignInRePairRequiredError(error)
        || error instanceof MachineInstallationBindingInvalidError
        || (error instanceof Error && error.name === 'MachineSignInRePairUnavailableError'
            && 'code' in error && error.code === MACHINE_SIGN_IN_RE_PAIR_UNAVAILABLE);
}

export function isMachineIdConflictError(error: unknown): error is MachineIdConflictError {
    // Avoid relying on `instanceof`: bundlers / test runners may load multiple module instances.
    if (!error || typeof error !== 'object') return false;
    const maybe = error as Record<string, unknown>;
    if (maybe.name !== 'MachineIdConflictError' || !hasMachineId(error)) return false;
    return error.machineId.length > 0;
}

export function isMachineRevokedError(error: unknown): error is MachineRevokedError {
    if (!error || typeof error !== 'object') return false;
    const maybe = error as Record<string, unknown>;
    if (maybe.name !== 'MachineRevokedError' || !hasMachineId(error)) return false;
    return error.machineId.length > 0;
}

export function isMachineReplacedError(error: unknown): error is MachineReplacedError {
    if (!error || typeof error !== 'object') return false;
    const maybe = error as Record<string, unknown>;
    if (maybe.name !== 'MachineReplacedError' || !hasMachineId(error)) return false;
    return error.machineId.length > 0 && typeof maybe.replacementMachineId === 'string' && maybe.replacementMachineId.length > 0;
}

export function isMachineContentPublicKeyMismatchError(error: unknown): error is MachineContentPublicKeyMismatchError {
    if (!error || typeof error !== 'object') return false;
    const maybe = error as Record<string, unknown>;
    if (maybe.name !== 'MachineContentPublicKeyMismatchError' || !hasMachineId(error)) return false;
    return error.machineId.length > 0 && typeof maybe.reason === 'string' && maybe.reason.length > 0;
}
