import { z } from 'zod/mini';
import { createPersistentUiState, usePersistentUiStateValue } from './persistentUiState';

const NativeRendererQuarantineSchema = z.nullable(z.object({
    renderer: z.enum(['ios-ghosttykit', 'android-termux']),
    expiresAtMs: z.number().check(z.positive()),
}));
export type NativeRendererQuarantine = z.infer<typeof NativeRendererQuarantineSchema>;

// Attributed renderer failures are device observations, independent of preferences.
export const terminalNativeRendererQuarantineState = createPersistentUiState<NativeRendererQuarantine>(
    'terminal-renderer-quarantine-v1',
    value => z.catch(NativeRendererQuarantineSchema, null).parse(value),
);

export function useTerminalNativeRendererQuarantine(): NativeRendererQuarantine {
    return usePersistentUiStateValue(terminalNativeRendererQuarantineState, 'native') ?? null;
}

export function writeTerminalNativeRendererQuarantine(value: NativeRendererQuarantine): void {
    terminalNativeRendererQuarantineState.set('native', value);
}
