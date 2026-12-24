import { describe, expect, it } from 'vitest';
import type { ApiTokenSettingsToken } from '@/components/settings/apiTokens/apiTokenSettingsController';
import { buildEmbedParentGrantV1, deriveEmbedAccessFromGrantV1 } from '@happier-dev/protocol/embed';

import {
    DEFAULT_EMBED_DRAFT,
    buildEmbedGrant,
    buildEmbedUpdateInput,
    isEmbedEnforcedEdit,
    listEmbedSummaryParts,
    readEmbedDraft,
    readEmbedDraftIssue,
    setEmbedNewChat,
    setEmbedConnectedServices,
    setEmbedSessions,
    setEmbedVisitorsMayStartComputer,
    type EmbedDraft,
} from './embedDraft';

const MODEL = { agentTargetKey: 'agent:claude/claude', providerConnectionId: null, modelId: 'claude-sonnet-4-5' } as const;
const CREATE = { machineId: 'machine-1', agentTargetKey: 'agent:claude/claude' } as const;

function draft(overrides: Partial<EmbedDraft> = {}): EmbedDraft {
    return {
        ...DEFAULT_EMBED_DRAFT,
        label: 'Leads dashboard',
        access: { ...DEFAULT_EMBED_DRAFT.access, sites: ['https://crm.acme.dev'], send: true, approve: true, models: [MODEL] },
        config: { ...DEFAULT_EMBED_DRAFT.config, organization: { folderId: 'folder-leads', tagIds: ['tag-inbound'] } },
        ...overrides,
    };
}

function summaryFor(value: EmbedDraft): ApiTokenSettingsToken {
    return {
        tokenId: '11111111-1111-4111-8111-111111111111',
        label: value.label,
        displayPrefix: 'hap_v1_1234abcd',
        createdAt: '2026-09-24T10:00:00.000Z',
        lastUsedAt: null,
        expiresAt: '2026-12-23T10:00:00.000Z',
        hasEncryptionAccess: false,
        hasUnattendedTeamAccess: false,
        grant: buildEmbedParentGrantV1(value.access, value.config),
        parentTokenId: null,
        activeChildCount: 0,
        embedConfig: value.config,
    };
}

describe('embed draft', () => {
    it('starts a new embed on the default permission mode only, so approvals the owner kept cannot be skipped', () => {
        expect(DEFAULT_EMBED_DRAFT.access.permissionModes).toEqual(['default']);
        // Stamped on the grant: a per-message mode override from the browser is refused unless allowed.
        expect(buildEmbedGrant({ ...DEFAULT_EMBED_DRAFT, access: { ...DEFAULT_EMBED_DRAFT.access, sites: ['https://crm.acme.dev'] } }).permissionModes).toEqual(['default']);
    });

    it('reads the enforced options from the grant, the rest from the embed configuration', () => {
        const original = draft();
        const read = readEmbedDraft(summaryFor(original));

        expect(read.access).toEqual(deriveEmbedAccessFromGrantV1(summaryFor(original).grant));
        expect(read.access).toMatchObject({ send: true, approve: true, models: [MODEL], sites: ['https://crm.acme.dev'] });
        expect(read.config).toEqual(original.config);
        expect(read.label).toBe('Leads dashboard');
    });

    it('creates the token with the one parent grant derivation and the embed configuration', () => {
        const connectedServices = { v: 2 as const, bindingsByServiceId: {
            'happier.agent.claude/claude-subscription': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
        } };
        const value = setEmbedNewChat(setEmbedConnectedServices(setEmbedSessions(draft(), CREATE), connectedServices), true);

        const grant = buildEmbedGrant(value);

        expect(grant).toEqual(buildEmbedParentGrantV1(value.access, value.config));
        expect(grant.create?.placement).toEqual({ folderId: 'folder-leads', tagIds: ['tag-inbound'] });
        expect(grant.actions?.ids).toContain('session.spawn_new');
        expect(grant.create?.connectedServices).toEqual(connectedServices);
        expect(value.config.newChat).toEqual({ enabled: true });
    });

    it('stores an explicit Connected Service override in the creation grant and restores Account-default inheritance when omitted', () => {
        const created = setEmbedSessions(draft(), CREATE);
        const connectedServices = { v: 2 as const, bindingsByServiceId: {
            'happier.agent.claude/claude-subscription': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
        } };
        const bound = setEmbedConnectedServices(created, connectedServices);
        expect(bound.access.create?.connectedServices).toEqual(connectedServices);
        expect(setEmbedConnectedServices(bound, undefined).access.create).not.toHaveProperty('connectedServices');
        expect(setEmbedConnectedServices({ ...created, access: { ...created.access, create: null } }, connectedServices)).toEqual({ ...created, access: { ...created.access, create: null } });
    });

    it('sends only the configuration for presentation edits, including the new-chat choice', () => {
        const withSessions = setEmbedSessions(draft(), CREATE);
        const original = summaryFor(withSessions);

        const presentation = buildEmbedUpdateInput(original, {
            ...readEmbedDraft(original),
            config: { ...readEmbedDraft(original).config, ui: { attachments: false }, style: { v: 1, radius: 'round' } },
        });
        expect(presentation).toEqual({ tokenId: original.tokenId, embedConfig: expect.objectContaining({ ui: { attachments: false } }) });

        const newChat = buildEmbedUpdateInput(original, setEmbedNewChat(readEmbedDraft(original), true));
        expect(newChat).toEqual({ tokenId: original.tokenId, embedConfig: expect.objectContaining({ newChat: { enabled: true } }) });

        expect(buildEmbedUpdateInput(original, readEmbedDraft(original))).toBeNull();
    });

    it('saves whether visitors may start the computer without signing anybody out, and turning it off leaves no trace', () => {
        const original = summaryFor(draft());
        const on = setEmbedVisitorsMayStartComputer(readEmbedDraft(original), true);
        expect(buildEmbedUpdateInput(original, on)).toEqual({ tokenId: original.tokenId, embedConfig: { ...original.embedConfig, visitorsMayStartComputer: true } });
        expect(isEmbedEnforcedEdit(original, on)).toBe(false);
        expect(buildEmbedUpdateInput(original, setEmbedVisitorsMayStartComputer(on, false))).toBeNull();
    });

    it('rebuilds the grant for an access edit and for an organization edit while creation is on', () => {
        const original = summaryFor(setEmbedSessions(draft(), CREATE));
        const read = readEmbedDraft(original);

        const approveOff = buildEmbedUpdateInput(original, { ...read, access: { ...read.access, approve: false } });
        expect(approveOff?.grant).toEqual(buildEmbedParentGrantV1({ ...read.access, approve: false }, read.config));
        expect(approveOff).not.toHaveProperty('embedConfig');

        const moved = buildEmbedUpdateInput(original, { ...read, config: { ...read.config, organization: { folderId: null, tagIds: ['tag-inbound'] } } });
        expect(moved?.grant?.create?.placement).toEqual({ folderId: null, tagIds: ['tag-inbound'] });
    });

    it('keeps the stored chat and computer scope when another permission changes', () => {
        const targets = { sessions: ['session-in-scope'], machines: ['machine-in-scope'] };
        const original = summaryFor(draft());
        const stored = { ...original, grant: { ...original.grant, targets } };
        const read = readEmbedDraft(stored);

        expect(buildEmbedUpdateInput(stored, read)).toBeNull();
        const updated = buildEmbedUpdateInput(stored, { ...read, access: { ...read.access, send: false } });
        expect(updated?.grant?.targets).toEqual(targets);
    });

    it('holds a new chat edit until the creation computer is in scope', () => {
        const original = summaryFor(setEmbedNewChat(setEmbedSessions(draft(), CREATE), true));
        const read = readEmbedDraft(original);
        const outside = { ...read, access: { ...read.access, targets: { sessions: ['chosen-session'], machines: [] } } };
        const inside = { ...outside, access: { ...outside.access, targets: { sessions: [], machines: [CREATE.machineId] } } };

        expect(readEmbedDraftIssue(outside)).toBe('create_not_granted');
        expect(buildEmbedUpdateInput(original, outside)).toBeNull();
        expect(readEmbedDraftIssue(inside)).toBeNull();
        expect(buildEmbedUpdateInput(original, inside)?.grant?.targets).toEqual(inside.access.targets);
    });

    it('turns sessions off as one decision: no creation grant and no new chats', () => {
        const on = setEmbedNewChat(setEmbedSessions(draft(), CREATE), true);
        const off = setEmbedSessions(on, null);

        expect(off.access.create).toBeNull();
        expect(off.config.newChat).toBeNull();
        expect(setEmbedNewChat(off, true).config.newChat).toBeNull();
        const grant = buildEmbedGrant(off);
        expect(grant.create).toBeNull();
        expect(grant.actions?.ids).not.toContain('session.spawn_new');
    });

    it('summarizes a row with only the facts that differ from quiet defaults, in a fixed order', () => {
        expect(listEmbedSummaryParts(summaryFor(draft())).map((part) => part.kind)).toEqual(['sites', 'sendAndApprove', 'models', 'folder']);
        const viewOnly = draft({ access: { ...DEFAULT_EMBED_DRAFT.access, sites: ['https://status.acme.dev'], send: false }, config: DEFAULT_EMBED_DRAFT.config });
        expect(listEmbedSummaryParts(summaryFor(viewOnly)).map((part) => part.kind)).toEqual(['sites', 'viewOnly']);
    });

    it('never calls approve-only access "View only": approval is its own granted fact', () => {
        const approveOnly = draft({ access: { ...DEFAULT_EMBED_DRAFT.access, sites: ['https://crm.acme.dev'], send: false, approve: true }, config: DEFAULT_EMBED_DRAFT.config });
        expect(deriveEmbedAccessFromGrantV1(buildEmbedGrant(approveOnly))).toMatchObject({ send: false, approve: true });
        expect(listEmbedSummaryParts(summaryFor(approveOnly)).map((part) => part.kind)).toEqual(['sites', 'approve']);
    });

    it('holds "only these models" with none chosen as an issue, never as a grant or an update', () => {
        const original = summaryFor(draft());
        const choosing = { ...readEmbedDraft(original), access: { ...readEmbedDraft(original).access, models: [] } };

        expect(readEmbedDraftIssue(choosing)).toBe('models_required');
        expect(buildEmbedUpdateInput(original, choosing)).toBeNull();
        expect(readEmbedDraftIssue(readEmbedDraft(original))).toBeNull();
    });

    it('holds "only these chats" with none chosen as an issue, never as a grant or an update', () => {
        const original = summaryFor(draft());
        const choosing = { ...readEmbedDraft(original), access: { ...readEmbedDraft(original).access, targets: { sessions: [], machines: [] } } };

        expect(readEmbedDraftIssue(choosing)).toBe('targets_required');
        expect(buildEmbedUpdateInput(original, choosing)).toBeNull();
    });
});
