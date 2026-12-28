import { describe, expect, it } from 'vitest';

import { resolveSessionHandoffPickerSourceMachine } from './resolveSessionHandoffPickerSourceMachine';

describe('resolveSessionHandoffPickerSourceMachine', () => {
    it('prefers the current session metadata machine id over a divergent source machine hint', () => {
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: ' machine_target ',
            sessionMetadata: { machineId: ' machine_source ' },
        })).toMatchObject({ ok: true, sourceMachineId: 'machine_source' });
    });

    it.each(['canonical only', 'matching links'] as const)('uses the linked Machine when machineId is missing (%s)', (format) => {
        const link = {
            v: 1, machineId: ' machine_direct ', remoteSessionId: 'claude_session_1',
            source: { kind: 'claudeConfig', configDir: '/Users/tester/.claude' },
        };
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: ' machine_target ',
            sessionMetadata: {
                externalSessionV1: { ...link, agentId: 'claude' },
                ...(format === 'matching links' ? { directSessionV1: { ...link, providerId: 'claude' } } : {}),
            },
        })).toMatchObject({ ok: true, sourceMachineId: 'machine_direct', transcriptStorage: 'direct' });
    });

    it('falls back to released directSessionV1.machineId when machineId is missing', () => {
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: ' machine_target ',
            sessionMetadata: {
                directSessionV1: {
                    v: 1,
                    providerId: 'claude',
                    machineId: ' machine_legacy ',
                    remoteSessionId: 'claude_session_1',
                    source: { kind: 'claudeConfig', configDir: '/Users/tester/.claude' },
                },
            },
        })).toMatchObject({ ok: true, sourceMachineId: 'machine_legacy' });
    });

    it('falls back to the provided source machine id when session metadata is missing', () => {
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: ' machine_target ',
            sessionMetadata: null,
        })).toMatchObject({ ok: true, sourceMachineId: 'machine_target' });
    });

    it('returns null when no non-empty machine id is available', () => {
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: '   ',
            sessionMetadata: { machineId: null },
        })).toMatchObject({ ok: true, sourceMachineId: null });
    });

    it('does not use a Machine hint when the transcript link is invalid', () => {
        expect(resolveSessionHandoffPickerSourceMachine({
            sourceMachineId: 'machine_target',
            sessionMetadata: { externalSessionV1: { machineId: '' } },
        })).toMatchObject({ ok: false, error: 'linked_session_invalid' });
    });
});
