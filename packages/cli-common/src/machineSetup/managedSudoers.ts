import { MachineSetupEffectError } from './effectError.js';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { MachineAdminAccessV1Schema, type MachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MachineRecipeStepV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

export const MANAGED_SUDOERS_PATH = '/etc/sudoers.d/90-happier-daemon';
export const BOOTSTRAP_ADMINISTRATOR_STEP_ID = 'bootstrap-administrator';

/** Preserve the standard daemon's installed grant; other native users own separate files. */
export function resolveManagedSudoersPath(daemonUsername: string): string {
    // Sudo ignores drop-ins with dots or tildes. Hex keeps admitted usernames
    // distinct without putting either character in the sudoers filename.
    return daemonUsername === 'happier' ? MANAGED_SUDOERS_PATH
        : `${MANAGED_SUDOERS_PATH}-${Buffer.from(daemonUsername, 'utf8').toString('hex')}`;
}

function render(daemonUsername: string, policy: Exclude<MachineAdminAccessV1, { mode: 'none' }>): string {
    return policy.mode === 'preauthorized' ? `${daemonUsername} ALL=(ALL:ALL) NOPASSWD: ALL\n`
        // Target only the daemon-to-administrator hop. The administrator's
        // own sudo policy stays responsible for the subsequent hop to root.
        : `Defaults>${policy.administratorUsername} targetpw, timestamp_timeout=0\n${daemonUsername} ALL=(${policy.administratorUsername}) PASSWD: ALL\n`;
}

/** Produces data only; the shared setup file backend owns activation/removal. */
export function buildManagedSudoersSteps(input: Readonly<{
    daemonUsername: string; previousPolicy: MachineAdminAccessV1; policy: MachineAdminAccessV1;
}>): Extract<MachineRecipeStepV1, { kind: 'file' }>[] {
    const previous = MachineAdminAccessV1Schema.parse(input.previousPolicy);
    const policy = MachineAdminAccessV1Schema.parse(input.policy);
    if (previous.mode === 'none' && policy.mode === 'none') return [];
    // Sudoers identities use the same admitted native-user grammar as setup.
    MachineRecipeStepV1Schema.parse({ id: 'daemon-principal', kind: 'user', username: input.daemonUsername });
    const path = resolveManagedSudoersPath(input.daemonUsername);
    // sudo asks nothing when an account switches to itself. It reads ALL and other uppercase alias tokens as
    // selectors, not literal account names.
    const isDaemonUser = policy.mode === 'ask' && policy.administratorUsername === input.daemonUsername;
    if (policy.mode === 'ask' && (isDaemonUser || /^[A-Z][A-Z0-9_]*$/.test(policy.administratorUsername))) {
        throw new MachineSetupEffectError('required_fact_unavailable', { kind: 'native_check_unavailable',
            reason: 'required_fact_unavailable', requiredFact: 'distinctAdministrator',
            remedy: isDaemonUser
                ? `Happier runs as ${input.daemonUsername} on this Machine, so it can't ask for that account's own password. Enter another account that may use sudo (add one on this Machine first if it has none), or choose Preauthorized.`
                : `sudo reads ${policy.administratorUsername} as an alias, not as an account. Enter an administrator account with another name.` });
    }
    const expectedContentDigest = previous.mode === 'none' ? undefined
        : computeSha256HexDigest(render(input.daemonUsername, previous));
    const file = { id: 'machine-admin-access-sudoers', kind: 'file' as const,
        path, owner: 'root', group: 'root', mode: 0o440,
        ...(expectedContentDigest ? { expectedContentDigest } : {}) };
    return [policy.mode === 'none' ? { ...file, state: 'absent' }
        : { ...file, state: 'present', content: { kind: 'literal', value: render(input.daemonUsername, policy) }, validate: 'sudoers' }];
}

/** File identity/mode checks belong to the native observer, not this byte owner. */
export function recognizeManagedSudoersDropIn(content: string, daemonUsername: string): 'valid' | 'invalid' {
    if (!MachineRecipeStepV1Schema.safeParse({ id: 'daemon-principal', kind: 'user', username: daemonUsername }).success) return 'invalid';
    if (content === render(daemonUsername, { version: 1, mode: 'preauthorized' })) return 'valid';
    const grant = content.slice(content.indexOf('\n') + 1);
    const prefix = `${daemonUsername} ALL=(`;
    const separator = ') PASSWD: ALL\n';
    const end = grant.indexOf(separator, prefix.length);
    if (!grant.startsWith(prefix) || end < 0) return 'invalid';
    const policy = MachineAdminAccessV1Schema.safeParse({ version: 1, mode: 'ask',
        administratorUsername: grant.slice(prefix.length, end) });
    if (!policy.success || policy.data.mode !== 'ask') return 'invalid';
    try {
        const [step] = buildManagedSudoersSteps({ daemonUsername, previousPolicy: { version: 1, mode: 'none' }, policy: policy.data });
        return step?.content?.kind === 'literal' && step.content.value === content ? 'valid' : 'invalid';
    } catch { return 'invalid'; }
}
