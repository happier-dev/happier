import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import type { MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

export { MANAGED_SUDOERS_PATH, resolveManagedSudoersPath, buildManagedSudoersSteps, recognizeManagedSudoersDropIn } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';

/** Render the install recipe for an administrator already at the target console. */
export function buildManagedAskSudoersConsoleCommand(step: Extract<MachineRecipeStepV1, { kind: 'file' }>): string | undefined {
    if (step.content?.kind !== 'literal' || !step.owner || !step.group || step.mode === undefined) return undefined;
    const script = [
        'set -eu',
        'candidate=$(mktemp "$1.XXXXXX")',
        'cleanup() { rm -f -- "$candidate"; }',
        'trap cleanup 0',
        "trap 'exit 130' INT TERM",
        'printf "%s" "$2" > "$candidate"',
        'chown "$3" "$candidate"',
        'chmod "$4" "$candidate"',
        'visudo -cf "$candidate" >/dev/null',
        // A hard link publishes the checked file atomically and fails if anything already owns the destination.
        'if ln -T -- "$candidate" "$1" 2>/dev/null; then',
        '  printf "Ask each time is set up.\\n"',
        '  exit 0',
        'fi',
        // Compare byte encodings with coreutils. Minimal Linux installs can omit cmp (diffutils).
        'if [ ! -L "$1" ] && [ -f "$1" ] && expected=$(od -An -tx1 -v -- "$candidate") && existing=$(od -An -tx1 -v -- "$1") && [ "$expected" = "$existing" ]; then',
        '  printf "Ask each time is already set up.\\n"',
        '  exit 0',
        'fi',
        'if [ -e "$1" ] || [ -L "$1" ]; then',
        '  printf "Review it with sudo visudo -f %s. If it is Happier\'s, remove it and run this command again.\\n" "$1" >&2',
        'else',
        '  printf "Could not install %s.\\n" "$1" >&2',
        'fi',
        'exit 1',
    ].join('\n');
    const args = [step.path, step.content.value, `${step.owner}:${step.group}`, step.mode.toString(8)];
    return `sudo -- sh -c ${safeBashSingleQuote(script)} sh ${args.map(safeBashSingleQuote).join(' ')}`;
}
