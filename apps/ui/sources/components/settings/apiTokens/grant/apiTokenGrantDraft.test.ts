import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, isApiTokenGrantActionAllowedV1, readApiTokenDeployChoiceV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import {
    apiTokenGrantOffersAutomations,
    apiTokenGrantSendsMessages,
    areApiTokenGrantsEqual,
    isApiTokenGrantDraftSendable,
    readApiTokenGrantOriginInput,
    resolveApiTokenGrantDraftIssues,
    setApiTokenGrantAllActions,
    setApiTokenGrantAnyAutomation,
    setApiTokenGrantProfile,
    setApiTokenGrantDeployApproval,
    setApiTokenGrantSelection,
    readApiTokenGrantSelection,
    toggleApiTokenGrantAutomation,
} from './apiTokenGrantDraft';

afterEach(() => vi.unstubAllGlobals());

it('replaces Read-only membership only when the person picks a different Action scope', () => {
    const readOnly = { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: 'builtin:read_only' as const } };
    expect(isApiTokenGrantDraftSendable(readOnly)).toBe(true);
    expect(setApiTokenGrantAllActions(readOnly, true)).toEqual(API_TOKEN_FULL_GRANT_V1);
    const limited = setApiTokenGrantAllActions(readOnly, false);
    expect(resolveApiTokenGrantDraftIssues(limited)).toEqual(['actions_required']);
    expect(isApiTokenGrantDraftSendable({
        ...limited, actions: { families: [], ids: ['session.list'] },
    })).toBe(true);
});

it('ends a saved-profile binding and everything it carried when the person picks Actions by hand', () => {
    const bound = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list', 'artifact.list'] },
        actionPolicy: { 'artifact.list': { approvalRequiredSurfaces: ['mcp' as const] } }, approvalProfileUnavailable: 'deleted' as const,
        approvalProfile: { profileId: 'profile-1', profileRevision: { headerVersion: 1, bodyVersion: 1 } } };
    expect(setApiTokenGrantAllActions(bound, true)).toEqual(API_TOKEN_FULL_GRANT_V1);
    expect(setApiTokenGrantAllActions(bound, false)).toEqual({
        ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [] },
    });
    const chosen = setApiTokenGrantSelection(bound, { families: [], ids: ['artifact.list'] });
    expect(chosen).toEqual({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['artifact.list'] } });
    expect(isApiTokenGrantDraftSendable(chosen)).toBe(true);
});

describe('a key’s own Actions edited in the picker', () => {
    const stored: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: ['filesystem'], ids: ['session.list', 'session.stop'] },
        actionPolicy: {
            'session.stop': { enabled: false },
            'session.list': { disabledSurfaces: ['mcp'] },
            'daemon.filesystem.readFile': { approvalRequiredSurfaces: ['api', 'mcp'] },
        } };

    it('keeps every stored row of an Action still selected, a whole group’s included, when an unrelated one is ticked', () => {
        const picked = readApiTokenGrantSelection(stored);
        const next = setApiTokenGrantSelection(stored, { ...picked, ids: [...picked.ids, 'project.list'] });
        expect(next.actions).toEqual({ families: ['filesystem'], ids: ['session.list', 'session.stop', 'project.list'] });
        expect(next.actionPolicy).toEqual(stored.actionPolicy);
    });

    it('changes only the Ask first the person changed, on the surfaces a key calls through, and drops rows of unselected Actions', () => {
        const picked = readApiTokenGrantSelection(stored);
        const next = setApiTokenGrantSelection(stored, { families: [], ids: ['session.list', 'session.stop'],
            modes: { ...picked.modes, 'session.list': 'ask_first' } });
        expect(next.actionPolicy).toEqual({
            'session.stop': { enabled: false },
            'session.list': { disabledSurfaces: ['mcp'], approvalRequiredSurfaces: ['api', 'mcp'] },
        });
        const allowed = setApiTokenGrantSelection(next, { ...readApiTokenGrantSelection(next), modes: { 'session.list': 'allowed' } });
        expect(allowed.actionPolicy?.['session.list']).toEqual({ disabledSurfaces: ['mcp'] });
    });
});

describe('the Automatic or Ask of a key that can deploy', () => {
    const automatic: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['deployments.deploy'] },
        targets: { sessions: [], machines: [], environments: ['staging'] }, deployApproval: 'automatic' };
    const pick = (grant: ApiTokenGrantV1, ids: string[], modes = readApiTokenGrantSelection(grant).modes) =>
        setApiTokenGrantSelection(grant, { families: [], ids, modes });

    it.each([
        ['allowed', {}, 'automatic'],
        ['Ask first', { approvalRequiredSurfaces: ['api'] }, 'ask'],
        ['Off', { enabled: false }, null],
    ] satisfies [string, NonNullable<ApiTokenGrantV1['actionPolicy']>[string], ReturnType<typeof readApiTokenDeployChoiceV1>][])('keeps the deployment choice consistent with a profile that sets deploy to %s', (_mode, deploy, choice) => {
        const changed = setApiTokenGrantProfile(automatic, {
            id: 'profile-1', access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 },
            profile: { id: 'profile-1', name: 'Deployments', unlistedDefault: 'off',
                actions: { 'deployments.deploy': deploy, 'session.list': {} } },
        });
        expect(readApiTokenDeployChoiceV1(changed)).toBe(choice);
        expect(isApiTokenGrantActionAllowedV1(changed, 'deployments.deploy')).toBe(choice !== null);
        expect(isApiTokenGrantDraftSendable(changed)).toBe(true);
    });

    it('recognizes a saved Automatic grant after Ask and back to Automatic', () => {
        const saved = { deployApproval: 'automatic' as const, ...API_TOKEN_FULL_GRANT_V1,
            actions: automatic.actions, targets: automatic.targets };
        const ask = setApiTokenGrantDeployApproval(saved, 'ask');
        expect(areApiTokenGrantsEqual(saved, ask)).toBe(false);
        expect(areApiTokenGrantsEqual(saved, setApiTokenGrantDeployApproval(ask, 'automatic'))).toBe(true);
    });

    it('stays when the key gets more Actions, and ends with the deploy itself', () => {
        const ask = setApiTokenGrantDeployApproval(automatic, 'ask');
        expect(ask.deployApproval).toBeUndefined();
        expect(pick(automatic, ['deployments.deploy', 'session.list']).deployApproval).toBe('automatic');
        const widerAsk = pick(ask, ['deployments.deploy', 'session.list']);
        expect(widerAsk.deployApproval).toBeUndefined();
        expect(readApiTokenGrantSelection(widerAsk).modes).toEqual({ 'deployments.deploy': 'ask_first' });
        for (const ended of [pick(automatic, ['session.list']), setApiTokenGrantAllActions(automatic, true)]) {
            expect(ended).not.toHaveProperty('deployApproval');
            expect(isApiTokenGrantDraftSendable(ended)).toBe(true);
        }
    });

    it('starts on Automatic when the person picks the deploy, and is the same answer in the list and in its own row', () => {
        const picked = pick({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.list'] } }, ['session.list', 'deployments.deploy']);
        expect(picked.deployApproval).toBe('automatic');
        const asked = pick(picked, ['deployments.deploy'], { 'deployments.deploy': 'ask_first' });
        expect(asked).not.toHaveProperty('deployApproval');
        expect(asked).not.toHaveProperty('actionPolicy');
        const saved = { ...automatic, actionPolicy: { 'deployments.deploy': { approvalRequiredSurfaces: ['mcp' as const] } } };
        expect(setApiTokenGrantDeployApproval(saved, 'automatic')).toEqual(automatic);
    });
});

describe('Environment-only grants', () => {
    it('keeps their Environment operand in validation and edit identity', () => {
        const grant = { ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['deployments.deploy', 'action.operations.get'] },
            targets: { sessions: [], machines: [], environments: ['staging'] } };
        expect(resolveApiTokenGrantDraftIssues(grant)).toEqual([]);
        expect(isApiTokenGrantDraftSendable(grant)).toBe(true);
        expect(areApiTokenGrantsEqual(grant, { ...grant,
            targets: { ...grant.targets, environments: ['production'] } })).toBe(false);
    });
});

describe('grant website input', () => {
    it('refuses a percent-encoded hostname even when the browser URL constructor accepts it', () => {
        const NativeURL = URL;
        const invalidOrigin = 'https://not%20an%20origin';
        // Chrome 154.0.8037.92 returned these fields in both the app and a blank tab.
        // URL is the browser boundary; grant normalization and protocol admission stay real.
        vi.stubGlobal('URL', class extends NativeURL {
            private readonly capturedOrigin: string | null;

            constructor(input: string | URL, base?: string | URL) {
                const captured = ['https://not an origin', invalidOrigin].includes(String(input));
                super(captured ? 'https://example.invalid' : input, base);
                this.capturedOrigin = captured ? invalidOrigin : null;
            }

            override get origin() { return this.capturedOrigin ?? super.origin; }
            override get hostname() { return this.capturedOrigin ? 'not%20an%20origin' : super.hostname; }
        });

        expect(readApiTokenGrantOriginInput('not an origin', [])).toEqual({ ok: false, reason: 'invalid' });
        expect(readApiTokenGrantOriginInput(invalidOrigin, [])).toEqual({ ok: false, reason: 'invalid' });
        expect(isApiTokenGrantDraftSendable({ ...API_TOKEN_FULL_GRANT_V1, origins: [invalidOrigin] })).toBe(false);
        expect(readApiTokenGrantOriginInput('app.example.com/path?next=yes', [])).toEqual({ ok: true, origin: 'https://app.example.com' });
    });

    it('retains canonical websites, loopback development origins and duplicate detection', () => {
        for (const [input, origin] of [
            ['app.example.com/path', 'https://app.example.com'],
            ['localhost:5173/path', 'http://localhost:5173'],
            ['127.0.0.1:5173', 'http://127.0.0.1:5173'],
            ['[::1]:5173/path', 'http://[::1]:5173'],
            ['https://xn--bcher-kva.example', 'https://xn--bcher-kva.example'],
            ['https://a%2Eb.example/path', 'https://a.b.example'],
        ] as const) {
            expect(readApiTokenGrantOriginInput(input, [])).toEqual({ ok: true, origin });
            expect(readApiTokenGrantOriginInput(input, [origin])).toEqual({ ok: false, reason: 'duplicate' });
        }
        expect(readApiTokenGrantOriginInput('http://example.com', [])).toEqual({ ok: false, reason: 'invalid' });
        expect(readApiTokenGrantOriginInput('ftp://example.com', [])).toEqual({ ok: false, reason: 'invalid' });
    });
});

describe('grant Automation restriction (C-05)', () => {
    const limited = setApiTokenGrantAllActions(API_TOKEN_FULL_GRANT_V1, false);
    const grantingOnly = (id: string): ApiTokenGrantV1 => ({ ...limited, actions: { families: [], ids: [id] } });

    it('offers the Automation choice only while Run now is granted or a restriction exists', () => {
        expect(apiTokenGrantOffersAutomations(API_TOKEN_FULL_GRANT_V1)).toBe(true);
        expect(apiTokenGrantOffersAutomations(limited)).toBe(false);
        expect(apiTokenGrantOffersAutomations(grantingOnly('session.message.send'))).toBe(false);
        expect(apiTokenGrantOffersAutomations(grantingOnly('workflow.trigger.run_now'))).toBe(true);
        // A restriction that outlived its Run now grant stays visible so it can be removed.
        expect(apiTokenGrantOffersAutomations({ ...limited, actions: { families: [], ids: ['session.message.send'] }, automationIds: ['brief'] })).toBe(true);
    });

    it('tells a token that can send messages to a Session from one that cannot', () => {
        expect(apiTokenGrantSendsMessages(API_TOKEN_FULL_GRANT_V1)).toBe(true);
        expect(apiTokenGrantSendsMessages(grantingOnly('session.message.send'))).toBe(true);
        expect(apiTokenGrantSendsMessages(limited)).toBe(false);
        expect(apiTokenGrantSendsMessages(grantingOnly('session.transcript.get'))).toBe(false);
    });

    it('restricts Run now to the chosen Automations through the protocol grant', () => {
        const runNow = grantingOnly('workflow.trigger.run_now');
        const only = setApiTokenGrantAnyAutomation(runNow, false);
        expect(resolveApiTokenGrantDraftIssues(only)).toEqual(['automations_required']);
        expect(isApiTokenGrantDraftSendable(only)).toBe(false);

        const chosen = toggleApiTokenGrantAutomation(toggleApiTokenGrantAutomation(only, 'brief'), 'digest');
        expect(chosen.automationIds).toEqual(['brief', 'digest']);
        expect(resolveApiTokenGrantDraftIssues(chosen)).toEqual([]);
        expect(isApiTokenGrantDraftSendable(chosen)).toBe(true);
        expect(areApiTokenGrantsEqual(chosen, { ...chosen, automationIds: ['digest', 'brief'] })).toBe(true);

        expect(toggleApiTokenGrantAutomation(chosen, 'brief').automationIds).toEqual(['digest']);
        expect(setApiTokenGrantAnyAutomation(chosen, true).automationIds).toBeNull();
    });
});
