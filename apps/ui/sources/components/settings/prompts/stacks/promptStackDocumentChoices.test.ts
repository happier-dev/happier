import { describe, expect, it } from 'vitest';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { promptStackDocumentChoices } from './promptStackDocumentChoices';

describe('qualified Context document choices', () => {
    it('excludes only attached references from the admitted Home, not an equal-id foreign document', () => {
        const artifact: DecryptedArtifact = { id: 'doc', title: 'Document', header: { kind: 'prompt_doc.v2', title: 'Document' },
            isDecrypted: true, body: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const input = { artifacts: [artifact], serverId: 'home', untitled: 'Untitled',
            attachedRefs: [{ kind: 'doc' as const, artifactId: 'doc', serverId: 'foreign' }] };
        expect(promptStackDocumentChoices(input).map(choice => choice.id)).toEqual(['doc']);
        expect(promptStackDocumentChoices({ ...input, attachedRefs: [{ kind: 'doc', artifactId: 'doc', serverId: 'home' }] })).toEqual([]);
        expect(promptStackDocumentChoices({ ...input, attachedRefs: [{ kind: 'doc', artifactId: 'doc' }] })).toEqual([]);
    });
    it('says which Team a document belongs to, and nothing of your own', () => {
        const own: DecryptedArtifact = { id: 'own', title: 'Notes', header: { kind: 'prompt_doc.v2', title: 'Notes' },
            isDecrypted: true, body: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const teams: DecryptedArtifact = { ...own, id: 'teams', owner: { kind: 'team', teamId: 'team-slipway' }, ownerDisplayName: 'Slipway crew' };
        expect(promptStackDocumentChoices({ artifacts: [own, teams], serverId: 'home', attachedRefs: [], untitled: 'Untitled' })
            .map(choice => choice.description)).toEqual([undefined, t('crews.fromTeam', { name: 'Slipway crew' })]);
    });
    it('does not offer an unsupported bundle as a skill', () => {
        const artifact: DecryptedArtifact = { id: 'dashboard', title: 'Dashboard',
            header: { v: 1, kind: 'prompt_bundle.v2', title: 'Dashboard', bundleSchemaId: 'dashboard.v1' },
            isDecrypted: true, body: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        expect(promptStackDocumentChoices({ artifacts: [artifact], serverId: 'home', attachedRefs: [], untitled: 'Untitled' })).toEqual([]);
    });
    it('offers documents and memory for Context while skills stay outside stacks', () => {
        const artifacts: DecryptedArtifact[] = [
            ['doc', 'prompt_doc.v2'], ['skill', 'prompt_bundle.v2'], ['memory', 'memory_doc.v1'], ['other', 'workflow-definition.v1'],
        ].map(([id, kind]) => ({ id: id!, title: id!, header: { kind, title: id, ...(kind === 'prompt_bundle.v2' ? { bundleSchemaId: 'skills.skill_md_v1' } : {}) }, isDecrypted: true,
            body: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }));
        const input = { artifacts, serverId: 'captured-home', attachedRefs: [], untitled: 'Untitled' };
        expect(promptStackDocumentChoices(input).map(choice => [choice.kind, choice.value])).toEqual([
            ['doc', { kind: 'doc', artifactId: 'doc', serverId: 'captured-home' }],
            ['memory', { kind: 'doc', artifactId: 'memory', serverId: 'captured-home' }],
        ]);
        expect(promptStackDocumentChoices({ ...input, purpose: 'instructions' }).map(choice => choice.id)).toEqual(['doc']);
        expect(promptStackDocumentChoices({ ...input, attachedRefs: [{ kind: 'doc', artifactId: 'doc' }] }).map(choice => choice.id)).toEqual(['memory']);
        const lockedArtifacts: DecryptedArtifact[] = artifacts.map(artifact => ({
            id: artifact.id, title: null, isDecrypted: false, storageMode: 'e2ee',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            headerVersion: artifact.headerVersion, seq: artifact.seq, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt,
        }));
        expect(promptStackDocumentChoices({ ...input, artifacts: lockedArtifacts })).toEqual([]);
    });
});
