import { describe, expect, it } from 'vitest';

import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text/i18n';

import {
    formatServerRetentionDisclosure,
    formatServerRetentionRows,
    formatSessionRetentionSummary,
} from './formatServerRetentionPolicy';
import {
    hasFiniteRetentionPolicy,
    normalizeServerRetentionPolicyV2,
    type ServerRetentionPolicy,
} from './serverRetentionPolicy';

describe('serverRetentionPolicy', () => {
    it('treats missing legacy domain entries as non-finite instead of throwing', () => {
        const policy = {
            policyVersion: 1,
            enabled: true,
            sessions: { mode: 'keep_forever' },
        } as unknown as ServerRetentionPolicy;

        expect(() => hasFiniteRetentionPolicy(policy)).not.toThrow();
        expect(hasFiniteRetentionPolicy(policy)).toBe(false);
        expect(formatServerRetentionRows(policy)).toHaveLength(1);
    });

    it('renders unknown complete-policy domains instead of silently dropping them', () => {
        const policy = normalizeServerRetentionPolicyV2({
            version: 2,
            enabled: true,
            complete: true,
            domains: [{ id: 'futureDomain', policy: { mode: 'delete_older_than', days: 9 } }],
        });

        expect(formatServerRetentionRows(policy)).toEqual([{
            key: 'futureDomain',
            title: 'futureDomain',
            detail: expect.any(String),
        }]);
        expect(hasFiniteRetentionPolicy(policy)).toBe(true);
    });

    it('distinguishes an incomplete legacy policy from a complete keep-forever policy', () => {
        const legacy = {
            policyVersion: 1,
            enabled: true,
            sessions: { mode: 'keep_forever' },
        } as unknown as ServerRetentionPolicy;

        expect(formatSessionRetentionSummary(legacy)).not.toBe(formatSessionRetentionSummary({
            enabled: false,
            completeness: 'complete',
            domains: [],
        }));
    });
});

describe('formatServerRetentionDisclosure', () => {
    it('describes cloud-copy removal without presenting it as session deletion', () => {
        const policy = normalizeServerRetentionPolicyV2({
            version: 2,
            enabled: true,
            complete: true,
            domains: [{ id: 'sessions', policy: { mode: 'remove_cloud_copy', inactivityDays: 30 } }],
        });

        expect(formatServerRetentionDisclosure(policy)).toContain('cloud copies of inactive sessions after 30 days');
        expect(formatSessionRetentionSummary(policy)).toContain('cloud copies of inactive sessions after 30 days');
    });

    it('describes a sidechain policy as compact user-facing subagent cleanup copy', () => {
        const policy = normalizeServerRetentionPolicyV2({
            version: 2,
            enabled: true,
            complete: true,
            domains: [{ id: 'sessionSidechainMessages', policy: { mode: 'delete_older_than', days: 7 } }],
        });

        expect(formatServerRetentionDisclosure(policy)).toBe(
            'This Home cleans up subagent transcripts after 7 days.',
        );
    });

    it('claims no cleanup from an older Home whose automatic deletion is off', () => {
        expect(formatServerRetentionDisclosure({
            policyVersion: 1,
            enabled: false,
            sessions: { mode: 'delete_inactive', inactivityDays: 30, requires: ['updatedAt', 'lastActiveAt'] },
        } as unknown as ServerRetentionPolicy)).toBeNull();
    });

    it('lists multiple cleanup policies in one comma-separated sentence', () => {
        const policy = normalizeServerRetentionPolicyV2({
            version: 2,
            enabled: true,
            complete: true,
            domains: [
                { id: 'sessions', policy: { mode: 'delete_inactive', inactivityDays: 30 } },
                { id: 'sessionSidechainMessages', policy: { mode: 'delete_older_than', days: 7 } },
            ],
        });

        expect(formatServerRetentionDisclosure(policy)).toBe(
            'This Home cleans up inactive sessions after 30 days, subagent transcripts after 7 days.',
        );
    });

    it('keeps German nouns capital inside the sentence and counts days in their case', async () => {
        const before = getPreferredLanguage();
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        try {
            expect(formatServerRetentionDisclosure(normalizeServerRetentionPolicyV2({
                version: 2, enabled: true, complete: true,
                domains: [{ id: 'publicShareAccessLogs', policy: { mode: 'delete_older_than', days: 90 } }],
            }))).toBe('Dieses Home räumt auf: Zugriffslogs zu öffentlichen Freigaben nach 90 Tagen.');
        } finally { setPreferredLanguageFromSettings(before); }
    });
});
