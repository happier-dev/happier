import type { ManagedBootstrapCredentialInvocationBinding } from '@happier-dev/protocol/actions/executor/types';
import { isPluginError, PluginError } from '../../plugins/errors.js';

type ActionExecutionResultModule = typeof import('@happier-dev/protocol/actions/actionExecutionResult');
let actionExecutionResultPromise: Promise<ActionExecutionResultModule> | undefined;
function loadActionExecutionResult(): Promise<ActionExecutionResultModule> {
    return (actionExecutionResultPromise ??= import('@happier-dev/protocol/actions/actionExecutionResult').catch(error => {
        actionExecutionResultPromise = undefined;
        throw error;
    }));
}

export type ManagedBootstrapCredentialByteLease = Readonly<{
    kind: 'bytes';
    bytes: Uint8Array;
    dispose(): Promise<void>;
}>;

/** One acquisition admission and byte custody owner for Account and daemon hosts. */
export function createManagedBootstrapCredentialByteService(input: Readonly<{
    binding?: ManagedBootstrapCredentialInvocationBinding;
    signal: AbortSignal;
    isCurrent(): boolean;
    retainCleanup(cleanup: Readonly<{ dispose(): Promise<void> }>): void;
    unavailable(): Error;
    registerRawForRedaction?(value: string): void;
}>): Readonly<{
    assertActive(): void;
    materializeBootstrapCredential(): Promise<ManagedBootstrapCredentialByteLease>;
    materializeGuestHostCredential(): Promise<ManagedBootstrapCredentialByteLease>;
}> {
    const assertActive = () => {
        if (input.signal.aborted) throw input.unavailable();
    };
    const admitAcquisition = async () => {
        assertActive();
        if (!input.isCurrent() || !input.binding || !await input.binding.isCurrent()) throw input.unavailable();
        assertActive();
    };
    const materialize = (readCredential: ManagedBootstrapCredentialInvocationBinding['readBootstrapCredential'] | undefined): Promise<ManagedBootstrapCredentialByteLease> => {
        if (!readCredential) return Promise.reject(input.unavailable());
        let bytes: Uint8Array | null = null;
        let materialization: Promise<ManagedBootstrapCredentialByteLease> | null = null;
        const dispose = async () => {
            // A handler may settle without awaiting its acquisition.
            await materialization?.catch(() => undefined);
            bytes?.fill(0);
        };
        try { input.retainCleanup({ dispose }); }
        catch (error) { return Promise.reject(error); }
        materialization = (async () => {
            try {
                await admitAcquisition();
                bytes = await readCredential(input.registerRawForRedaction);
                assertActive();
                if (bytes.byteLength === 0) throw input.unavailable();
                input.registerRawForRedaction?.(new TextDecoder().decode(bytes));
                return Object.freeze({ kind: 'bytes' as const, bytes, dispose });
            } catch (error) {
                bytes?.fill(0);
                if (isPluginError(error)) throw error;
                const { ManagedMachineControllerError } = await import('./controllerErrors.js');
                if (error instanceof ManagedMachineControllerError && error.details?.kind === 'managedNative') {
                    throw new PluginError({ code: error.code, details: error.details, failureCause: error.failureCause });
                }
                const { readUnexpectedActionErrorDiagnosticV1 } = await loadActionExecutionResult();
                const { errorCode } = readUnexpectedActionErrorDiagnosticV1(error);
                throw new PluginError({ code: errorCode ?? 'plugin_service_unavailable' });
            }
        })();
        return materialization;
    };
    return Object.freeze({
        assertActive,
        materializeBootstrapCredential: () => materialize(input.binding?.readBootstrapCredential),
        materializeGuestHostCredential: () => materialize(input.binding?.readGuestHostCredential),
    });
}
