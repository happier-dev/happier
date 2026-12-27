import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationV3SettingsSchema, type AutomationV3Settings } from '@happier-dev/protocol/automations/automationApiV3';

import { createCliSettingsDeclarationActionFixture as createCliSettingsDeclarationAction } from './settingsDeclarationAction.test-support';

afterEach(() => vi.restoreAllMocks());

describe('headless Automation setting declarations', () => {
    const baseUrl = 'https://automation-owner.test';
    const home = { serverId: 'automation-owner', serverHttpBaseUrl: baseUrl };
    const credentials = { token: 'automation-account', encryption: null };
    const capAnchor = 'settings.workflowRuns.maxActiveRunsPerMachine';
    const retentionAnchor = 'settings.workflowRuns.runRetention';

    it.each([
        { anchor: capAnchor, value: 2_147_483_647, expected: { maxActiveRunsPerMachine: 2_147_483_647, runRetention: 'keepForever' } },
        { anchor: retentionAnchor, value: 'thirtyDays', expected: { maxActiveRunsPerMachine: 17, runRetention: 'thirtyDays' } },
    ] as const)('writes $anchor through the server owner and preserves its sibling', async ({ anchor, value, expected }) => {
        let persisted: AutomationV3Settings = { maxActiveRunsPerMachine: 17, runRetention: 'keepForever' };
        // Only HTTP is replaced: declaration admission, domain mutation and strict schemas remain real.
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            expect(url).toBe(`${baseUrl}/v3/automations/settings`);
            expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
            return { data: persisted };
        });
        vi.spyOn(axios, 'put').mockImplementation(async (url, body, config) => {
            expect(url).toBe(`${baseUrl}/v3/automations/settings`);
            expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
            // Only the changed setting is sent, so a save elsewhere keeps its own.
            expect(Object.values(body as object)).toEqual([value]);
            persisted = AutomationV3SettingsSchema.parse({ ...persisted, ...body as object });
            return { data: persisted };
        });
        const action = createCliSettingsDeclarationAction({ credentials, ...home });
        expect(await action({ actionId: 'settings.set', input: { anchor, value }, context: { surface: 'cli' } }))
            .toEqual({ anchor, value });
        expect(persisted).toEqual(expected);
        expect(await action({ actionId: 'settings.get', input: { anchor }, context: { surface: 'cli' } }))
            .toEqual({ anchor, value });
    });

    it.each([
        { anchor: capAnchor, value: 0 },
        { anchor: retentionAnchor, value: 'invented' },
    ])('rejects invalid $anchor without reading or writing the server', async input => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'put');
        const action = createCliSettingsDeclarationAction({ credentials, ...home });
        expect(await action({ actionId: 'settings.set', input, context: { surface: 'cli' } }))
            .toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it.each([
        { actionId: 'settings.get', input: { anchor: capAnchor, includeVersion: true } },
        { actionId: 'settings.set', input: { anchor: capAnchor, value: 3, expectedSettingsVersion: 1 } },
        { actionId: 'settings.set', input: { anchor: retentionAnchor, value: 'thirtyDays', reversal: { kind: 'capture' } } },
    ] as const)('rejects Account preference version/reversal semantics for $actionId', async request => {
        const read = vi.spyOn(axios, 'get');
        const write = vi.spyOn(axios, 'put');
        const action = createCliSettingsDeclarationAction({ credentials, ...home });
        expect(await action({ ...request, context: { surface: 'cli' } }))
            .toMatchObject({ ok: false, errorCode: 'setting_conditional_mutation_unsupported' });
        expect(read).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it('does not write once the captured credential has retired', async () => {
        const write = vi.spyOn(axios, 'put');
        const action = createCliSettingsDeclarationAction({ credentials, ...home, isCredentialCurrent: () => false });
        expect(await action({ actionId: 'settings.set', input: { anchor: capAnchor, value: 3 }, context: { surface: 'cli' } }))
            .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
        expect(write).not.toHaveBeenCalled();
    });

    it('does not write when cancelled while the credential is checked', async () => {
        const controller = new AbortController();
        const write = vi.spyOn(axios, 'put');
        const action = createCliSettingsDeclarationAction({ credentials, ...home,
            isCredentialCurrent: () => { controller.abort(); return true; } });
        await expect(action({ actionId: 'settings.set', input: { anchor: capAnchor, value: 3 },
            context: { surface: 'cli', signal: controller.signal } })).rejects.toMatchObject({ name: 'AbortError' });
        expect(write).not.toHaveBeenCalled();
    });

    it('does not disclose the updated field after the captured credential retires during the write', async () => {
        let current = true;
        let persisted: AutomationV3Settings = { maxActiveRunsPerMachine: 7, runRetention: 'keepForever' };
        vi.spyOn(axios, 'put').mockImplementation(async (_url, body) => {
            persisted = AutomationV3SettingsSchema.parse({ ...persisted, ...body as object });
            current = false;
            return { data: persisted };
        });
        const action = createCliSettingsDeclarationAction({ credentials, ...home,
            isCredentialCurrent: async () => current });
        expect(await action({ actionId: 'settings.set', input: { anchor: capAnchor, value: 3 }, context: { surface: 'cli' } }))
            .toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
        expect(persisted).toEqual({ maxActiveRunsPerMachine: 3, runRetention: 'keepForever' });
    });

    it('preserves a server admission refusal without writing through another owner', async () => {
        const refusal = Object.assign(new Error('automation feature disabled'), { response: { status: 404 } });
        const write = vi.spyOn(axios, 'put').mockRejectedValue(refusal);
        const action = createCliSettingsDeclarationAction({ credentials, ...home });
        await expect(action({ actionId: 'settings.set', input: { anchor: capAnchor, value: 3 }, context: { surface: 'cli' } }))
            .rejects.toBe(refusal);
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('rejects malformed full records before disclosing a setting', async () => {
        const malformed = { data: { maxActiveRunsPerMachine: 7, runRetention: 'invented' } };
        vi.spyOn(axios, 'get').mockResolvedValue(malformed);
        vi.spyOn(axios, 'put').mockResolvedValue(malformed);
        const action = createCliSettingsDeclarationAction({ credentials, ...home });
        await expect(action({ actionId: 'settings.get', input: { anchor: capAnchor }, context: { surface: 'cli' } }))
            .rejects.toBeDefined();
        await expect(action({ actionId: 'settings.set', input: { anchor: capAnchor, value: 3 }, context: { surface: 'cli' } }))
            .rejects.toBeDefined();
    });
});
