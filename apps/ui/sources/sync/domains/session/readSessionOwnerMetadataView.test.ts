import { buildCommittedLaunchMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { projectSessionStartPresetV1, resolveSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { describe, expect, it } from 'vitest';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import {
    readSessionOwnerMetadataStartProvenance,
    readSessionOwnerMetadataStartSettings,
    readSessionOwnerMetadataView,
    readSessionOwnerMetadataViewPreferences,
    resolveSessionOwnerMetadataViewRead,
} from './readSessionOwnerMetadataView';

const METADATA = Object.freeze({ path: '/Users/tester/project', host: 'tester.local' });

describe('readSessionOwnerMetadataViewPreferences', () => {
    it('reads preferences emitted by the canonical owner-metadata producer', () => {
        const created = createSessionOwnerMetadataV1({ metadata: { ...METADATA,
            work: { viewPreferences: { toolCalls: 'hidden' } } } });
        if (!created.ok) throw new Error('Expected valid owner metadata');
        expect(readSessionOwnerMetadataViewPreferences(created.ownerMetadata)).toEqual({ toolCalls: 'hidden' });
    });
    it.each([0, 1])('reads known preferences from layout %s without changing retained plugin work', layout => {
        const work = { viewPreferences: { showToolCalls: false, futurePreference: true }, pluginWork: { retained: true } };
        const owner = { ...METADATA, work };
        const view = readSessionOwnerMetadataView({ metadataLayoutVersion: layout,
            metadata: { ...METADATA, work: { viewPreferences: { showToolCalls: true } } },
            ownerMetadataView: owner });
        const expected = layout === 0 ? 'shown' : 'grouped';
        expect(readSessionOwnerMetadataViewPreferences(view)).toEqual({ toolCalls: expected });
        expect(owner.work).toBe(work);
        expect(owner.work.pluginWork).toEqual({ retained: true });
    });

    it.each([undefined, null, 4, [], { viewPreferences: true }, { viewPreferences: { showToolCalls: 'yes' } }])(
        'leaves malformed or absent work preferences unset (%j)', work => {
            expect(readSessionOwnerMetadataViewPreferences({ ...METADATA, work })).toBeNull();
        },
    );

    it('does not recover preferences from an unavailable or unsupported owner projection', () => {
        const metadata = { ...METADATA, work: { viewPreferences: { showToolCalls: true } } };
        for (const session of [
            { metadataLayoutVersion: 1, metadata, ownerMetadataView: null },
            { metadataLayoutVersion: 2, metadata, ownerMetadataView: metadata },
        ]) expect(readSessionOwnerMetadataViewPreferences(readSessionOwnerMetadataView(session))).toBeNull();
    });
});

describe('readSessionOwnerMetadataStartSettings', () => {
    it('shows the saved owner facts and has no fallback for older or unreadable Sessions', () => {
        const sessionStartSettingsV1 = { coordinationHelperQuietReport: { value: { afterMinutes: 7 }, source: 'member' } };
        const created = createSessionOwnerMetadataV1({ metadata: { ...METADATA, work: { sessionStartSettingsV1 } } });
        if (!created.ok) throw new Error('Expected valid owner metadata');
        const ownerView = readSessionOwnerMetadataView({ metadataLayoutVersion: 1, metadata: METADATA,
            ownerMetadataView: projectSessionOwnerCompatibilityViewV1({
                sharedMetadata: { v: 1 }, ownerMetadata: created.ownerMetadata,
            }) });
        expect(readSessionOwnerMetadataStartSettings(ownerView)).toEqual(sessionStartSettingsV1);
        expect(readSessionOwnerMetadataStartSettings(METADATA)).toBeNull();
        expect(readSessionOwnerMetadataStartSettings(readSessionOwnerMetadataView({
            metadataLayoutVersion: 1, metadata: { ...METADATA, work: { sessionStartSettingsV1 } }, ownerMetadataView: null,
        }))).toBeNull();
    });
});

describe('resolveSessionOwnerMetadataViewRead', () => {
    it('respects an explicitly unavailable legacy owner view without treating bounded input as full metadata', () => {
        expect(resolveSessionOwnerMetadataViewRead({ metadataLayoutVersion: 0, metadata: METADATA, ownerMetadataView: null }))
            .toEqual({ kind: 'not_projected' });
        expect(readSessionOwnerMetadataView({ metadataLayoutVersion: 0, metadata: METADATA, ownerMetadataView: null })).toBeNull();
        expect(readSessionOwnerMetadataView({ metadataLayoutVersion: 0, metadata: METADATA })).toBe(METADATA);
    });
    it('separates a not-yet-projected owner view from a layout this build cannot read', () => {
        expect(resolveSessionOwnerMetadataViewRead({
            metadataLayoutVersion: 1,
            metadata: METADATA,
            ownerMetadataView: null,
        })).toEqual({ kind: 'not_projected' });

        expect(resolveSessionOwnerMetadataViewRead({
            metadataLayoutVersion: 2,
            metadata: METADATA,
            ownerMetadataView: METADATA,
        })).toEqual({ kind: 'unsupported_layout_version' });

        expect(resolveSessionOwnerMetadataViewRead({
            metadataLayoutVersion: null as never,
            metadata: METADATA,
            ownerMetadataView: METADATA,
        })).toEqual({ kind: 'unsupported_layout_version' });
    });

    it('reads the layout-appropriate owner view when one is available', () => {
        expect(resolveSessionOwnerMetadataViewRead({
            metadataLayoutVersion: 1,
            metadata: METADATA,
            ownerMetadataView: METADATA,
        })).toEqual({ kind: 'available', metadata: METADATA });

        expect(resolveSessionOwnerMetadataViewRead({
            metadata: METADATA,
        })).toEqual({ kind: 'available', metadata: METADATA });

        expect(resolveSessionOwnerMetadataViewRead({
            metadataLayoutVersion: 0,
            metadata: null,
        })).toEqual({ kind: 'not_projected' });
    });

    it('keeps the existing view projection collapsing every unreadable cause to null', () => {
        expect(readSessionOwnerMetadataView({
            metadataLayoutVersion: 1,
            metadata: METADATA,
            ownerMetadataView: METADATA,
        })).toBe(METADATA);
        expect(readSessionOwnerMetadataView({
            metadataLayoutVersion: 1,
            metadata: METADATA,
            ownerMetadataView: null,
        })).toBeNull();
        expect(readSessionOwnerMetadataView({
            metadataLayoutVersion: 2,
            metadata: METADATA,
            ownerMetadataView: METADATA,
        })).toBeNull();
    });
});

it('reopens the Session with its birth revision after editing or deleting the Preset', async () => {
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'My work',
        createdAt: 1, updatedAt: 1 });
    const row = ProfileRecordV1Schema.parse({ v: 1, id: profile.id, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile } });
    let rows = [{ record: row, revision: 7 }];
    const catalog = createProfileOperations({
        readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
            controlRevision: 'absent', records: rows, diagnostics: [], referenceGuardRevision: 1 }),
        writeRecord: async () => { throw new Error('Unexpected catalog write'); },
        deleteRecord: async () => { throw new Error('Unexpected catalog deletion'); },
    });
    const opened = await catalog.read({ id: profile.id });
    if (opened.status !== 'present') throw new Error('Expected opened Preset');
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const routing = { target, key: buildBackendTargetKeyV2(target) };
    const start = resolveSessionStartV1({ composer: { target: routing }, preset: projectSessionStartPresetV1(opened.profile),
        managed: {}, account: {}, routingFor: () => routing });
    if (!start.ok) throw new Error('Expected admitted start');
    const metadata = buildCommittedLaunchMetadata({ directory: METADATA.path, host: METADATA.host,
        options: { startProvenance: start.provenance } });
    const created = createSessionOwnerMetadataV1({ metadata });
    if (!created.ok) throw new Error('Expected valid owner metadata');
    const storedMetadata = JSON.stringify(created.ownerMetadata);
    const reopen = () => readSessionOwnerMetadataStartProvenance(readSessionOwnerMetadataView({
        metadataLayoutVersion: 1, ownerMetadataView: projectSessionOwnerCompatibilityViewV1({
            sharedMetadata: projectSessionSharedMetadataV1({ metadata }), ownerMetadata: JSON.parse(storedMetadata),
        }),
    }));
    rows = [{ record: { ...row, definition: { kind: 'inline', profile: { ...profile, name: 'Edited', updatedAt: 2 } } }, revision: 8 }];
    const edited = await catalog.read({ id: profile.id });
    expect(edited).toMatchObject({ status: 'present', profile: { profileRecordRevision: 8 } });
    const afterEdit = reopen();
    rows = [];
    expect((await catalog.read({ id: profile.id })).status).not.toBe('present');
    expect([afterEdit, reopen()]).toMatchObject([
        { profileId: profile.id, profileRevision: { record: 7 } },
        { profileId: profile.id, profileRevision: { record: 7 } },
    ]);
});

it('reads an older Session’s Preset identity with an unknown revision', () => {
    const stored = createSessionOwnerMetadataV1({ metadata: { ...METADATA, work: { sessionStartProvenanceV1: {
        profileId: 'my-work', target: 'preset',
    } } } });
    if (!stored.ok) throw new Error('Expected valid owner metadata');
    const reopened = readSessionOwnerMetadataView({ metadataLayoutVersion: 1, ownerMetadataView: stored.ownerMetadata });
    expect(readSessionOwnerMetadataStartProvenance(reopened)).toEqual({ profileId: 'my-work', target: 'preset' });
});
