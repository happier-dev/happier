import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { HostServiceCommandLaunch } from './serviceCommand';

/** Only the generation's original lease proves masking of its delivered values.
 * Reopening current grants cannot recover that proof after custody is lost. */
export function assertServiceOutputRedactionForHost(launch: HostAuthorizedPluginExecLaunch): void {
    if (!launch.secretRedactionLease?.isActive()) throw new PluginError({
        code: 'secret_redaction_redeploy_required',
        message: 'Redeploy the Environment to refresh secret masking before opening a shell or running a service command',
        retryable: false,
    });
}

/** Supplement an admitted command with the values it already holds. The
 * temporary lease covers only this command and never repairs the generation. */
export function prepareServiceCommandOutputRedactionForHost(launch: HostServiceCommandLaunch,
    knownValues: readonly string[], allowIncompleteSecretMasking?: true): HostServiceCommandLaunch {
    if (launch.secretRedactionLease?.isActive()) {
        launch.secretRedactionLease.add(knownValues);
        return launch;
    }
    if (!allowIncompleteSecretMasking) {
        assertServiceOutputRedactionForHost(launch);
        return launch;
    }
    const lease = createProviderRedactionLease({ values: knownValues.filter(value => value.length > 0) });
    return { ...launch, secretRedactionLease: lease, secretMasking: 'incomplete', async release() {
        try { await launch.release(); }
        finally { lease.close(); }
    } };
}
