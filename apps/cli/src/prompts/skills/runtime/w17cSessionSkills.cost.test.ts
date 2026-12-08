import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { FIRST_PARTY_SKILLS_V1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { prepareSessionSkillPlan } from './prepareSessionSkillPlan';
import * as nativeScanModule from '../native/scanNativeSkillRoots';

function makeSkillArtifact(id: string, name: string): AccountArtifact {
    const skillMd = encodeBase64(new TextEncoder().encode(`---\nname: ${name}\ndescription: Desc ${name}\n---\nBody\n`));
    return {
        artifactId: id,
        header: { v: 1, kind: 'prompt_bundle.v2', title: name, bundleSchemaId: 'skills.skill_md_v1' },
        body: JSON.stringify({
            v: 1,
            entries: [{ path: 'SKILL.md', contentBase64: skillMd, contentKind: 'utf8' }],
            createdAtMs: 1000,
            updatedAtMs: 1000,
        }),
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        ownerAccountId: 'acct-1',
        access: 'owner',
        encryptionMode: 'plain',
    } as unknown as AccountArtifact;
}

describe('W17-C CLI Session Skills batching & overlap cost contracts', () => {
    it('batches selected artifact skill reads via readMany (N -> 1) and overlaps native root scan', async () => {
        const skillIds = Array.from({ length: 12 }, (_, i) => `skill-${i}`);
        let releaseReadMany!: () => void;
        const readManyStarted = new Promise<void>(resolve => {
            // resolved synchronously inside readMany
            void resolve;
        });
        let nativeScanStartedBeforeReadManySettled = false;
        let readManySettled = false;

        const readSpy = vi.fn(async (id: string) => makeSkillArtifact(id, id));
        const readManySpy = vi.fn(async (ids: readonly string[]) => {
            await new Promise<void>(resolve => {
                releaseReadMany = () => {
                    readManySettled = true;
                    resolve();
                };
                // Give concurrent tasks a microtask to start before settling if they were overlapped
                setTimeout(() => releaseReadMany(), 15);
            });
            return ids.map(id => {
                if (id === 'skill-10') return { status: 'fulfilled' as const, value: null };
                if (id === 'skill-11') return { status: 'rejected' as const, reason: new Error('network_error') };
                return { status: 'fulfilled' as const, value: makeSkillArtifact(id, id) };
            });
        });

        const nativeSpy = vi.spyOn(nativeScanModule, 'scanNativeSkillRoots').mockImplementation((async () => {
            if (!readManySettled) nativeScanStartedBeforeReadManySettled = true;
            return { status: 'ok' as const, names: [] };
        }) as unknown as typeof nativeScanModule.scanNativeSkillRoots);

        try {
            const { plan, contents } = await prepareSessionSkillPlan({
                artifacts: {
                    list: vi.fn(),
                    read: readSpy,
                    readMany: readManySpy,
                } as unknown as Parameters<typeof prepareSessionSkillPlan>[0]['artifacts'],
                selected: {
                    items: skillIds.map(id => ({
                        kind: 'skill' as const,
                        id,
                        name: id,
                        selected: true,
                        reachEnabled: true,
                        selectable: true,
                        reason: 'rule_on' as const,
                        decidedBy: null,
                        sessionOverride: null,
                    })),
                    excludeNativeSkillNames: [],
                },
                agentSkills: {
                    delivery: 'folder',
                    nativeRoots: [],
                    supportsDisableNative: false,
                } as unknown as Parameters<typeof prepareSessionSkillPlan>[0]['agentSkills'],
                agentHasActionChannel: false,
                directory: '/tmp/project',
                purpose: 'start',
                assertCurrent: async () => {},
            });

            void readManyStarted;
            expect(readManySpy).toHaveBeenCalledTimes(1);
            expect(readManySpy.mock.calls[0]?.[0]).toEqual(skillIds);
            expect(readSpy).toHaveBeenCalledTimes(0);
            expect(nativeScanStartedBeforeReadManySettled).toBe(true);
            expect(contents.size).toBe(10 + FIRST_PARTY_SKILLS_V1.length);
            expect(plan.items.find(item => item.skillId === 'skill-10')).toBeUndefined();
            expect(plan.items.find(item => item.skillId === 'skill-11')?.reason).toBe('content_unreadable');
        } finally {
            nativeSpy.mockRestore();
        }
    });
});
