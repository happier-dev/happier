// OpenSSH's own reading of an address without configuration of its own; it connects to nothing.
export const sshConfigArguments = (argv: readonly string[]) => ['-e', `process.stdout.write(${JSON.stringify(
    `hostname ${String(argv.at(-1)).split('@').at(-1)}\nport 22\n`)})`];
