import { describe, expect, it } from 'vitest';
import { getActionSpecForCatalogSurface, listActionSpecsForCatalogSurface, searchActionDiscoveryDefinitionsForSurface } from '@happier-dev/protocol/actions/actionCatalog';

import { VoiceAssistantActionSchema, decodeVoiceAssistantActions } from '@happier-dev/protocol/voice/actions';

import { decodeVoiceToolInput, resolveVoiceActionExecution, VOICE_ACTION_EXECUTE_TOOL_NAME } from './voiceActionExecution';

describe('Voice Action ID ingress', () => {
    it('routes each published Action ID to the same spec as its declared Voice tool name', () => {
        for (const spec of listActionSpecsForCatalogSurface({ surface: 'voice' })) {
            const route = resolveVoiceActionExecution({ actionId: spec.id });
            expect(route?.spec, spec.id).toBe(spec);
            expect(route?.toolName).toBe(spec.bindings?.voiceClientToolName);
        }
    });

    it('finds and decodes a mounted read through the catalog schema without assigning a tool name', () => {
        const actionId = 'file.view.get';
        const decode = (input: unknown) => decodeVoiceToolInput(VOICE_ACTION_EXECUTE_TOOL_NAME, { actionId, input });
        const discovered = searchActionDiscoveryDefinitionsForSurface({ surface: 'voice', query: actionId });
        expect(discovered.some(row => row.id === actionId)).toBe(true);
        expect(decode({})).toEqual({ ok: true, toolName: VOICE_ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input: {} } });
        expect(decode({ tabId: 'file:src/main.ts' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(decode({ tabId: 7 })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        const wrapped = { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId, input: {} } };
        expect(decodeVoiceAssistantActions([{ t: actionId, args: {} }]).actions).toEqual([wrapped]);
        expect(VoiceAssistantActionSchema.parse(wrapped)).toEqual(wrapped);
        expect(decodeVoiceAssistantActions([wrapped], '', undefined, 'named_only').actions).toEqual([]);
        const unavailable = { surface: 'voice', voiceTransport: 'named_only' } as const;
        expect(getActionSpecForCatalogSurface({ ...unavailable, id: actionId })).toBe(null);
        expect(listActionSpecsForCatalogSurface(unavailable).some(row => row.id === actionId)).toBe(false);
        expect(searchActionDiscoveryDefinitionsForSurface({ ...unavailable, query: actionId })
            .some(row => row.id === actionId)).toBe(false);
        expect(decode({ unexpected: 'value' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(decode(null)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    });

    it.each(['scm.remote.setUrl', 'daemon.filesystem.listRoots'] as const)('withholds %s from Voice search and execution', actionId => {
        const discovered = searchActionDiscoveryDefinitionsForSurface({ surface: 'voice', query: actionId });
        expect(discovered.some(row => row.id === actionId)).toBe(false);
        expect(getActionSpecForCatalogSurface({ surface: 'voice', id: actionId })).toBe(null);
        expect(listActionSpecsForCatalogSurface({ surface: 'voice' }).some(row => row.id === actionId)).toBe(false);
        expect(decodeVoiceToolInput(VOICE_ACTION_EXECUTE_TOOL_NAME, { actionId, input: {} }))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    });
});
