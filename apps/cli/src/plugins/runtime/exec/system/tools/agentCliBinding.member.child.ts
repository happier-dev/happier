async function main() {
    if (process.argv[2] === 'mapped-agent-launch') {
        // Unit tests substitute only the OS RunAs observation; frame parsing,
        // materialization, member effect and supervised child remain real.
        const { readAgentLaunchFrame } = await import('@/daemon/agentIsolation/agentLaunchFrame');
        const { executeAgentLaunchPayload } = await import('@/daemon/agentIsolation/agentLaunchShim');
        const frame = await readAgentLaunchFrame(process.stdin);
        if ('action' in frame || !frame.nativeIdentity) throw new Error('Expected member launch');
        const result = await executeAgentLaunchPayload(frame, { agentHome: frame.nativeIdentity.home,
            input: process.stdin, stdout: process.stdout, stderr: process.stderr });
        process.exitCode = result.code ?? 1;
        return;
    }
    if (process.argv[2] === 'agent-install-effect') {
        const { runMemberAgentInstallEffect } = await import('@/capabilities/installJobs/memberInstallEffect');
        await runMemberAgentInstallEffect(process.stdin, process.stdout, new AbortController().signal);
        return;
    }
    throw new Error('Unknown member CLI fixture command');
}

void main().catch(error => {
    // Fixture pipes can carry launch credentials, so report only the error code.
    const code: unknown = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    process.stderr.write(JSON.stringify({ code: typeof code === 'string' ? code : 'member_cli_fixture_failed' }));
    process.exitCode = 1;
});
