import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { presentProjectSourceAddressRefusal, presentProjectSourceAddressRefusalCause } from './resolveProjectSourceAddress';

const unavailable = (errorCode?: string) => ({
    kind: 'unavailable' as const, address: 'https://github.com/acme/ops-tools', machineId: 'reader', ...(errorCode ? { errorCode } : {}),
});

// A refused check is said in words: the Machine asked and the cause, never the Action's machine code.
describe('a Machine that could not check an address', () => {
    it.each(['machine_offline', 'machine_unavailable', 'machine_socket_unavailable', 'MACHINE_RPC_UNREACHABLE'])('says %s as its cause, with no code in either line', code => {
        const resolution = unavailable(code);
        const title = presentProjectSourceAddressRefusal(resolution, 'projects.sources.addressCheckFailed', () => 'Build box');
        const cause = presentProjectSourceAddressRefusalCause(resolution);
        expect(title).toContain('Build box');
        expect(cause).toBe(t('errors.daemonUnavailableBody'));
        expect(`${title} ${cause}`).not.toContain(code);
    });
    // The check changes nothing, so a lost answer is a read to repeat, never an effect to "refresh and check" (NR-1).
    // The refusal's own Try again is that advice, so the bare retry sentence is not repeated beside it (RS-7).
    it.each(['action_outcome_unknown', 'outcome_unknown'])('says %s with no cause beside Try again, and never as an unconfirmed effect', code => {
        const resolution = unavailable(code);
        const cause = presentProjectSourceAddressRefusalCause(resolution);
        expect(cause).toBeNull();
        expect(presentProjectSourceAddressRefusal(resolution, 'projects.sources.addressCheckFailed', () => 'Build box'))
            .not.toContain(t('errors.scmOutcomeUnknown'));
    });
    it('says no cause, and no code, when the failure has no words of its own', () => {
        const resolution = unavailable('some_unworded_code');
        expect(presentProjectSourceAddressRefusal(resolution, 'projects.sources.addressCheckFailed', () => 'Build box'))
            .not.toContain('some_unworded_code');
        expect(presentProjectSourceAddressRefusalCause(resolution)).toBeNull();
    });
    it('has no cause for a refusal that is not a failed check', () => {
        expect(presentProjectSourceAddressRefusalCause({ kind: 'no_reachable_machine', address: 'x' })).toBeNull();
    });
});
