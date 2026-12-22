import { describe, expect, it } from 'vitest';
import { readNativeComposeLogsForHost } from '@/daemon/local/services/launch/nativeComposeLogs';
import { MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES } from '@/plugins/runtime/invocation/services/managedServiceNativeLogBudget';
import { readCaddyCertificateRenewalAttempt } from './nativeCaddyCertificateRenewal';

const hostname = 'renewal-fixture.example.test';
const issuerError = { level: 'error', ts: 1797421208.9749444, logger: 'tls.renew',
    msg: 'could not get certificate from issuer', identifier: hostname };
const renewalFailure = { level: 'error', ts: 1797421208.974994, logger: 'tls.renew',
    msg: 'will retry', error: `[${hostname}] Renew: fixture issuer unavailable` };
const renewalSuccess = { level: 'info', ts: 1797421210.213, logger: 'tls.renew',
    msg: 'certificate renewed successfully', identifier: hostname };
const log = (entries: readonly unknown[]) => entries.map(entry => JSON.stringify(entry)).join('\n');

describe("Caddy's pinned stock renewal logs", () => {
    it('projects exhausted renewal for the exact hostname without the private issuer error', () => {
        expect(readCaddyCertificateRenewalAttempt(log([issuerError]), hostname)).toBeNull();
        expect(readCaddyCertificateRenewalAttempt(log([renewalFailure]), 'another.example.test')).toBeNull();
        expect(readCaddyCertificateRenewalAttempt(log([issuerError, renewalFailure, {
            ...renewalFailure, logger: 'tls.obtain', ts: 1797421211,
        }]), hostname)).toEqual({ lastAttemptAt: 1797421208974, failureCode: 'certificate_renewal_failed' });
    });

    it('uses the newer completed renewal when Docker interleaves its log streams', () => {
        expect(readCaddyCertificateRenewalAttempt(log([renewalSuccess, renewalFailure]), hostname))
            .toEqual({ lastAttemptAt: 1797421210213, failureCode: null });
    });

    it('can observe the latest renewal when older Caddy entries exceed a diagnostic page', async () => {
        const signal = new AbortController().signal;
        const maxBytes = MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES;
        const older = `${JSON.stringify(issuerError)}\n`.repeat(Math.ceil(maxBytes / JSON.stringify(issuerError).length));
        const options = { kind: 'read' as const, signal, maxBytes, window: 'latest' as const };
        const logs = await readNativeComposeLogsForHost({ containerIds: ['installed-caddy'],
            async run(_args, _signal, capture) {
                capture?.output?.onChunk('stderr', Buffer.from(older));
                capture?.output?.onChunk('stderr', Buffer.from(`${log([renewalSuccess])}\n`));
                return { exitCode: 0 };
            },
        }, options);
        expect(logs.kind).toBe('page');
        if (logs.kind !== 'page') return;
        expect(readCaddyCertificateRenewalAttempt(logs.page.text, hostname))
            .toEqual({ lastAttemptAt: 1797421210213, failureCode: null });
    });
});
