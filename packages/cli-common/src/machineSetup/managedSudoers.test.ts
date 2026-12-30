import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildManagedSudoersSteps, recognizeManagedSudoersDropIn } from './managedSudoers.js';

// Native validators are genuine OS boundaries. CI/developer hosts may provide
// either implementation; explicit paths also support an unpacked upstream binary.
const validators = [
    { name: 'classic sudo', executable: process.env.HAPPIER_TEST_VISUDO_CLASSIC
        ?? (existsSync('/usr/sbin/visudo.ws') ? '/usr/sbin/visudo.ws' : '/usr/sbin/visudo') },
    { name: 'sudo-rs', executable: process.env.HAPPIER_TEST_VISUDO_RS ?? '/usr/lib/cargo/bin/visudo' },
];

describe.each(validators)('managed sudoers accepted by $name', ({ executable }) => {
    it.skipIf(!existsSync(executable))('validates Ask and preauthorized policies using the native parser', () => {
        const root = mkdtempSync(join(tmpdir(), 'managed-sudoers-validator-'));
        try {
            for (const policy of [
                { version: 1, mode: 'ask', administratorUsername: 'qa126admin' },
                { version: 1, mode: 'preauthorized' },
            ] as const) {
                const [step] = buildManagedSudoersSteps({ daemonUsername: 'happier',
                    previousPolicy: { version: 1, mode: 'none' }, policy });
                if (step?.content?.kind !== 'literal') throw new Error('Expected the managed sudoers file');
                const candidate = join(root, `sudoers-${policy.mode}`);
                writeFileSync(candidate, step.content.value, { mode: 0o440 });
                const result = spawnSync(executable, ['-c', '-f', candidate], { encoding: 'utf8' });
                expect(result.error).toBeUndefined();
                expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
            }
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});


describe('Ask policy privilege boundary', () => {
    it('grants only the daemon-to-administrator hop and leaves the administrator own sudo policy untouched', () => {
        const [step] = buildManagedSudoersSteps({ daemonUsername: 'alice', previousPolicy: { version: 1, mode: 'none' },
            policy: { version: 1, mode: 'ask', administratorUsername: 'operator' } });
        if (step?.content?.kind !== 'literal') throw new Error('Expected the managed sudoers file');
        expect(step.content.value).not.toContain('NOPASSWD:');
        expect(step.content.value).not.toContain('operator ALL=');
        expect(step.content.value).toBe('Defaults>operator targetpw, timestamp_timeout=0\nalice ALL=(operator) PASSWD: ALL\n');
        expect(recognizeManagedSudoersDropIn(step.content.value, 'alice')).toBe('valid');
        expect(recognizeManagedSudoersDropIn(step.content.value.replace('Defaults>operator', 'Defaults>other'), 'alice')).toBe('invalid');
    });

    it('refuses root as the Ask administrator', () => {
        expect(() => buildManagedSudoersSteps({ daemonUsername: 'alice', previousPolicy: { version: 1, mode: 'none' },
            policy: { version: 1, mode: 'ask', administratorUsername: 'root' } })).toThrow();
        expect(recognizeManagedSudoersDropIn('Defaults>root targetpw, timestamp_timeout=0\nalice ALL=(root) PASSWD: ALL\n', 'alice')).toBe('invalid');
    });

    it.each(['ALL', 'OPS_ADMINS'])('refuses %s as an Ask target because sudoers treats it as an alias', administratorUsername => {
        expect(() => buildManagedSudoersSteps({ daemonUsername: 'alice', previousPolicy: { version: 1, mode: 'none' },
            policy: { version: 1, mode: 'ask', administratorUsername } })).toThrowError(expect.objectContaining({
                reasonCode: 'required_fact_unavailable',
                failure: expect.objectContaining({ kind: 'native_check_unavailable', requiredFact: 'distinctAdministrator',
                    remedy: expect.stringContaining(administratorUsername) }),
            }));
        const content = `Defaults>${administratorUsername} targetpw, timestamp_timeout=0\nalice ALL=(${administratorUsername}) PASSWD: ALL\n`;
        expect(recognizeManagedSudoersDropIn(content, 'alice')).toBe('invalid');
    });

    it('refuses an Ask administrator that is the daemon account with a typed recovery', () => {
        expect(() => buildManagedSudoersSteps({ daemonUsername: 'alice', previousPolicy: { version: 1, mode: 'none' },
            policy: { version: 1, mode: 'ask', administratorUsername: 'alice' } })).toThrowError(expect.objectContaining({
                reasonCode: 'required_fact_unavailable',
                failure: expect.objectContaining({ kind: 'native_check_unavailable', requiredFact: 'distinctAdministrator',
                    // Names the account and both ways out; only the account name is dynamic.
                    remedy: expect.stringMatching(/\balice\b.*\bsudo\b.*\bPreauthorized\b/) }),
            }));
    });
});
