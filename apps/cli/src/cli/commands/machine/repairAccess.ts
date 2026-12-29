const usage = 'Usage: happier machine repair-access remove';

export async function runMachineRepairAccessCommand(args: readonly string[]): Promise<number> {
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        process.stdout.write(`${usage}\nRun this command as root on the computer whose SSH repair access you want to remove.\n`);
        return 0;
    }
    if (args.length !== 1 || args[0] !== 'remove') {
        process.stderr.write(`${usage}\n`);
        return 1;
    }
    if (process.platform !== 'linux') {
        process.stderr.write('platform_unsupported: SSH repair access is supported on Linux.\n');
        return 1;
    }
    if (process.getuid?.() !== 0) {
        process.stderr.write('needs_admin_to_remove_repair_access: Run this command as root on the computer.\n');
        return 1;
    }

    const { applyManagedSshRepairAccess } = await import('@happier-dev/plugins-machine-recipes');
    const result = await applyManagedSshRepairAccess({ kind: 'remove' });
    if (result.status === 'removed') {
        process.stdout.write('SSH repair access removed.\n');
        return 0;
    }
    process.stderr.write(`${result.status === 'refused' ? result.reason : 'repair_access_apply_failed'}\n`);
    return 1;
}
