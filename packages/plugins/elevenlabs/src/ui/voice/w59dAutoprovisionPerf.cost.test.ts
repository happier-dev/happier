import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { VoiceClientToolDefinition } from '@happier-dev/plugin-sdk/voice/client';
import { describe, expect, it, vi } from 'vitest';
import type { ElevenLabsProvisionRequest } from '../../protocol/voice/index.js';
import { createElevenLabsAutoprovision } from './autoprovision.js';

describe('W59-D ElevenLabs autoprovision performance cost contract', () => {
    it('hoists ElevenLabsProvisionToolSchema array schema to module scope instead of rebuilding per provision call', async () => {
        const source = readFileSync(fileURLToPath(new URL('./autoprovision.ts', import.meta.url)), 'utf8');
        const buildFnStart = source.indexOf('const buildProvisionInput');
        expect(buildFnStart).toBeGreaterThan(-1);
        const buildFnBody = source.slice(buildFnStart);
        // On HEAD: z.array(ElevenLabsProvisionToolSchema) is constructed inside buildProvisionInput on every call.
        expect(buildFnBody).not.toContain('z.array(ElevenLabsProvisionToolSchema)');

        // Behavioral verification across repeated create/update invocations
        const provision = vi.fn(async (request: ElevenLabsProvisionRequest) =>
            request.kind === 'update' ? { ok: true, updated: true } : { ok: true, agentId: 'agent_1' },
        );
        const tools: readonly VoiceClientToolDefinition[] = Object.freeze([Object.freeze({
            name: 'hostListMachines',
            description: 'Host-normalized machine inventory',
            parameters: Object.freeze({ type: 'object', additionalProperties: false, properties: Object.freeze({}) }),
            execute: async () => Object.freeze({ ok: true }),
        })]);
        const api = createElevenLabsAutoprovision({
            client: { provision },
            defaultVoiceId: 'voice_default',
            tools,
        });
        const signal = new AbortController().signal;
        for (let i = 0; i < 5; i += 1) {
            await expect(api.createAgent({}, signal)).resolves.toEqual({ agentId: 'agent_1' });
            await expect(api.updateAgent({ agentId: 'agent_1' }, signal)).resolves.toBeUndefined();
        }
        expect(provision).toHaveBeenCalledTimes(10);
    });
});
