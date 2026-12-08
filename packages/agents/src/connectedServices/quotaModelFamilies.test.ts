import { describe, expect, it } from 'vitest';

import {
    listConnectedServiceQuotaModelFamilyIds,
    resolveConnectedServiceQuotaModelFamily,
} from './quotaModelFamilies.js';

describe('connected service quota model families', () => {
    it('maps Antigravity models onto the usage groups whose windows they share', () => {
        expect(listConnectedServiceQuotaModelFamilyIds('antigravity')).toEqual(['gemini', '3p']);
        for (const modelId of ['gemini-4-neon', 'gemini-3.8-flash', 'gemini-pro-orchestrator-neon']) {
            expect(resolveConnectedServiceQuotaModelFamily('antigravity', modelId)).toBe('gemini');
        }
        for (const modelId of ['claude-opus-5-5', 'gpt-oss-120b-medium']) {
            expect(resolveConnectedServiceQuotaModelFamily('antigravity', modelId)).toBe('3p');
        }
    });

    it('leaves unknown models and services without a family', () => {
        expect(resolveConnectedServiceQuotaModelFamily('antigravity', 'default')).toBeNull();
        expect(resolveConnectedServiceQuotaModelFamily('antigravity', null)).toBeNull();
        expect(resolveConnectedServiceQuotaModelFamily('openai-codex', 'gpt-5.6-sol')).toBeNull();
        expect(listConnectedServiceQuotaModelFamilyIds('openai-codex')).toEqual([]);
    });
});
