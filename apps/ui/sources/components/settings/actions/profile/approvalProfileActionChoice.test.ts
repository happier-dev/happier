import { describe, expect, it } from 'vitest';
import { normalizeActionsSettingsV1, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readActionAudiencePolicy } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { resolveProfiledActionsSettingsV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { buildActionSettingsEntry } from '../buildActionSettingsEntries';
import { applyApprovalProfileSelection, addReadOnlyActions, readOnlyProfileActionIds } from './addApprovalProfileActions';
import { resolveApprovalProfileActionChoice, setApprovalProfileActionChoice, type ApprovalProfileActionMode } from './approvalProfileActionChoice';

const availability = { executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true, sessionHandoffEnabled: true, voiceShareDeviceInventory: true };
const empty: ApprovalProfileV1 = { id: 'p', name: 'Docs bot', unlistedDefault: 'off' };
const account = normalizeActionsSettingsV1({ v: 1 });

const settingsOf = (profile: ApprovalProfileV1, base: ActionsSettingsV1) => resolveProfiledActionsSettingsV1(base, profile.id, {
    boundProfile: { profile, resolution: { status: 'available', requestedId: profile.id } },
}).settings;
const entryOf = (actionId: string, settings: ActionsSettingsV1) =>
    buildActionSettingsEntry({ actionId: actionId as never, settings, availability });
function choiceOf(profile: ApprovalProfileV1, actionId: string, base = account) {
    const settings = settingsOf(profile, base);
    return resolveApprovalProfileActionChoice({ entry: entryOf(actionId, settings)!, settings, account: base, profile })!;
}
const choose = (profile: ApprovalProfileV1, actionId: string, mode: ApprovalProfileActionMode, base = account) =>
    setApprovalProfileActionChoice({ account: base, profile, actionId: actionId as never, choice: choiceOf(profile, actionId, base), mode });

describe('one answer for an Action in a profile', () => {
    it('reads back what it wrote, for every caller but the person’s own press', () => {
        const asks = choose(empty, 'session.stop', 'ask_first');
        expect(choiceOf(asks, 'session.stop').value).toBe('ask_first');
        expect(asks.actions?.['session.stop']?.approvalRequiredSurfaces).not.toContain('ui');
        const off = choose(asks, 'session.stop', 'off');
        expect(choiceOf(off, 'session.stop').value).toBe('off');
        expect(off.actions?.['session.stop']?.disabledSurfaces).toContain('ui');
        const on = choose(off, 'session.stop', 'allowed');
        expect(choiceOf(on, 'session.stop').value).toBe('allowed');
        expect(on.actions?.['session.stop']?.disabledSurfaces).toEqual([]);
    });

    it('has no single answer when callers differ', () => {
        const mixed: ApprovalProfileV1 = { ...empty, actions: { 'session.stop': { disabledSurfaces: ['agent'], approvalRequiredSurfaces: [] } } };
        expect(choiceOf(mixed, 'session.stop').value).toBeNull();
    });

    it('turns on an Action the Account has off only when the person says so here', () => {
        const accountOff = normalizeActionsSettingsV1({ v: 1, actions: { 'session.stop': { enabled: false } } });
        const added = applyApprovalProfileSelection({ profile: empty, account: accountOff, selection: { families: [], ids: ['session.stop'] },
            entryOf });
        expect(choiceOf(added, 'session.stop', accountOff).value).toBe('off');
        expect(choiceOf(choose(added, 'session.stop', 'allowed', accountOff), 'session.stop', accountOff).value).toBe('allowed');
    });
});

describe('adding Actions', () => {
    it('restores the profile’s App choice when Done saves Allowed for a previously disabled Action', () => {
        const profile = choose(empty, 'session.stop', 'off');
        expect(readActionAudiencePolicy(settingsOf(profile, account), 'session.stop', 'ui').mode).toBe('off');
        const edited = applyApprovalProfileSelection({ profile, account,
            selection: { families: [], ids: ['session.stop'], modes: { 'session.stop': 'allowed' } },
            entryOf });

        expect(readActionAudiencePolicy(settingsOf(edited, account), 'session.stop', 'ui').mode).toBe('default');
        expect(choiceOf(edited, 'session.stop').value).toBe('allowed');
        expect(readActionAudiencePolicy(account, 'session.stop', 'ui').mode).toBe('default');
    });

    it('keeps the Account’s stricter answers instead of allowing them', () => {
        const strict = normalizeActionsSettingsV1({ v: 1, actions: { 'session.list': { approvalRequiredSurfaces: ['agent'], disabledSurfaces: ['mcp'] } } });
        const added = applyApprovalProfileSelection({ profile: empty, account: strict, selection: { families: [], ids: ['session.list'] },
            entryOf });
        const settings = settingsOf(added, strict);
        expect(readActionAudiencePolicy(settings, 'session.list', 'agent').mode).toBe('ask_first');
        expect(readActionAudiencePolicy(settings, 'session.list', 'mcp').mode).toBe('off');
    });

    it('starts from Read only with exactly today’s read Actions, and nothing else', () => {
        const profile = addReadOnlyActions(empty, account);
        const ids = readOnlyProfileActionIds();
        expect(Object.keys(profile.actions!)).toEqual([...ids]);
        expect(ids).toContain('session.list');
        expect(ids).not.toContain('session.stop');
        expect(profile.unlistedDefault).toBe('off');
    });
});
