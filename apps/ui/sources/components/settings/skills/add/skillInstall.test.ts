import { describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SkillsRulesSetOutputV1Schema } from '@happier-dev/protocol/actions/specs/capabilityRules';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { t } from '@/text';
import type { ReachRulesChangeV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';

import { createSkill, acknowledgeSkillActionResult, acknowledgeSkillCreation, installSkills, previewSkillInstall, retrySkillRules, retrySkillInstallRules, retrySkillInstall, describeSkillInstallIncomplete } from './skillInstall';

/** The Action transport is the boundary: the Home answers `skills.install` / `skills.rules.set`. */
function home(answer: (actionId: string, input: unknown) => ActionExecuteResult) {
    const calls: { actionId: string; input: unknown }[] = [];
    const execute = vi.fn<MountedAuthoringActionExecute>(async (actionId, input) => {
        calls.push({ actionId, input });
        return answer(actionId, input);
    });
    return { execute, calls };
}

const POINTER = { kind: 'registry' as const, sourceId: 'builtin:skills-sh', itemId: 'mattpocock/skills/grill-me', version: '49dd158aa1b2c3d4e5f60718293a4b5c6d7e8f90' };
const RULES_CHANGE = { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] } as const satisfies ReachRulesChangeV1;

describe('installSkills (Add to library)', () => {
    it.each(['skills.create', 'skills.duplicate', 'skills.found.adopt'] as const)('retains %s acknowledgments and preserves domain refusals', actionId => {
        const receipt = acknowledgeSkillActionResult(actionId, { ok: false, errorCode: 'forbidden', error: 'Rules were refused',
            details: { skillIds: ['copy'], incomplete: [{ skillId: 'copy', step: 'rules' }] } });
        expect(receipt).toMatchObject({ skillIds: ['copy'], rulesMissing: ['copy'], failures: [{ code: 'forbidden', message: 'Rules were refused' }] });
        expect(receipt.failures?.[0]).not.toHaveProperty('skillId');
        expect(() => acknowledgeSkillActionResult(actionId, { ok: true, result: { ok: false, code: 'conflict' } }))
            .toThrow(expect.objectContaining({ code: 'conflict', message: 'conflict' }));
    });
    it('retains the first failed create receipt and repairs its rules without another creation', async () => {
        const { execute, calls } = home(action => action === 'skills.create'
            ? { ok: false, errorCode: 'forbidden', error: 'Rules request was refused',
                details: { skillIds: ['skill-1'], incomplete: [{ skillId: 'skill-1', step: 'rules' }] } }
            : { ok: true, result: { ok: true, revision: 2, items: [{ skillId: 'skill-1', rules: [], previous: [] }] } });
        const receipt = await createSkill(execute, { name: 'sample', files: [{ path: 'SKILL.md', contentKind: 'utf8',
            contentBase64: 'LS0tCm5hbWU6IHNhbXBsZQotLS0KSW5zdHJ1Y3Rpb25z' }] });
        expect(receipt).toMatchObject({ skillIds: ['skill-1'], rulesMissing: ['skill-1'], failures: [{ code: 'forbidden', message: 'Rules request was refused' }] });
        expect(await retrySkillInstallRules(execute, receipt)).toEqual({ ok: true, skillIds: ['skill-1'], rulesMissing: [], incomplete: [] });
        expect(calls.map(call => call.actionId)).toEqual(['skills.create', 'skills.rules.set']);
    });
    it('keeps the current typed rules retry failure beside the acknowledged skill', async () => {
        const { execute, calls } = home(() => ({ ok: false, errorCode: 'forbidden', error: 'Rules request was refused' }));
        const outcome = await retrySkillInstallRules(execute, { ok: true, skillIds: ['skill-1'], rulesMissing: ['skill-1'],
            incomplete: [{ skillId: 'skill-1', step: 'rules' }] });
        expect(outcome).toMatchObject({ skillIds: ['skill-1'], rulesMissing: ['skill-1'],
            failures: [{ skillId: 'skill-1', step: 'rules', code: 'forbidden', message: 'Rules request was refused' }] });
        expect(describeSkillInstallIncomplete(outcome)).toContain(t('errors.permissionDenied'));
        expect(describeSkillInstallIncomplete(outcome)).not.toContain('forbidden');
        expect(calls.map(call => call.actionId)).toEqual(['skills.rules.set']);
        const sessionReceipt = { skillId: 'session-skill', incomplete: 'session_include' as const,
            inclusion: { ok: false as const, code: 'session_unavailable' as const } };
        const session = acknowledgeSkillCreation(sessionReceipt);
        expect(session).toMatchObject({ failures: [{ skillId: 'session-skill', step: 'session_include',
            code: 'session_unavailable', message: 'session_unavailable' }] });
        expect(describeSkillInstallIncomplete(session)).toContain(t('common.requestFailed'));
        expect(describeSkillInstallIncomplete(session)).not.toContain('session_unavailable');
    });
    it('says a lost connection in words and keeps a refusal\'s own sentence, without their codes', async () => {
        const lost = home(() => ({ ok: false, ...normalizeActionExecutorThrownError(new TypeError('network error')) }));
        const request = { source: POINTER, selectPaths: ['skills/grill-me'] };
        expect(describeSkillInstallIncomplete(await installSkills(lost.execute, request))).toBe(t('errors.networkError'));
        const refused = home(() => ({ ok: false, errorCode: 'skill_too_large', error: 'This skill is larger than the Home accepts.' }));
        expect(describeSkillInstallIncomplete(await installSkills(refused.execute, request))).toBe('This skill is larger than the Home accepts.');
    });
    it.each(['internal_error', 'content_write_failed'])('says a connection lost after the first skill was added in words (%s)', async errorCode => {
        const lost = home(action => action === 'skills.install' ? { ok: false, errorCode, error: 'Failed to fetch',
            details: { skillIds: ['skill-1'], incomplete: [{ skillId: 'skill-1', step: 'rules' }] } } : { ok: false, errorCode, error: errorCode });
        const shown = describeSkillInstallIncomplete(await installSkills(lost.execute, { source: POINTER }));
        expect(shown).toBe(`${t('capabilities.skillAdd.partial.rules')} · ${t('errors.networkError')}`);
        const unexplained = describeSkillInstallIncomplete({ ok: true, skillIds: ['skill-1'], rulesMissing: [], incomplete: [],
            failures: [{ code: errorCode, message: errorCode }] });
        expect(unexplained).not.toContain(errorCode);
    });
    for (const missingRules of [false, true]) it(`retains and recovers the real batch owner's content failure without duplicating held content (missing rules: ${missingRules})`, async () => {
        const { createSkillInstallActionHarness } = await import('@/dev/testkit/harness/skillInstallActionHarness');
        const { skillFileFromBytesV1 } = await import('@happier-dev/protocol/prompts/library/skills/skillZipV1');
        const harness = createSkillInstallActionHarness();
        harness.setContentUnavailableAfter(1);
        harness.setRulesUnavailable(missingRules);
        const source = { kind: 'upload' as const, files: ['first', 'second', 'not-selected'].map(name => skillFileFromBytesV1(
            `${name}/SKILL.md`, new TextEncoder().encode(`---\nname: ${name}\n---\nInstructions`), 0o644,
        )) };
        const execute: MountedAuthoringActionExecute = async (action, input) => {
            const result = await harness.execute(action, input);
            if (missingRules && !result.ok) {
                throw Object.assign(new Error(result.error), { code: result.errorCode, details: result.details });
            }
            return result;
        };
        const outcome = await installSkills(execute, { source, selectPaths: ['first', 'second'] });
        expect(outcome).toMatchObject({ ok: false, error: 'quota_exceeded', skillIds: ['skill-1'] });
        expect(harness.artifacts.size).toBe(1);
        if (outcome.ok) throw new Error('Expected partial content failure');
        expect(outcome.previews?.map(item => [item.path, item.inLibrary])).toEqual([
            ['first', 'skill-1'], ['second', undefined], ['not-selected', undefined],
        ]);
        harness.setRulesUnavailable(false);
        const repaired = await retrySkillInstallRules(harness.execute, outcome);
        expect(repaired).toMatchObject({ ok: false, error: 'quota_exceeded', rulesMissing: [], incomplete: [], skillIds: ['skill-1'] });
        expect(harness.rules().map(rule => rule.skillId)).toEqual(['skill-1']);
        const stillMissing = await retrySkillInstall(harness.execute, repaired);
        expect(stillMissing).toMatchObject({ ok: false, error: 'quota_exceeded', skillIds: ['skill-1'] });
        expect(harness.artifacts.size).toBe(1);
        harness.setContentUnavailableAfter(null);
        const finished = await retrySkillInstall(harness.execute, stillMissing);
        expect(finished).toEqual({ ok: true, skillIds: ['skill-1', 'skill-2'], rulesMissing: [], incomplete: [] });
        expect([...harness.artifacts.keys()]).toEqual(['skill-1', 'skill-2']);
        expect(harness.rules().map(rule => rule.skillId)).toEqual(['skill-1', 'skill-2']);
    });

    it('retains every acknowledged identity and incomplete step, including a session step', async () => {
        const incomplete = [{ skillId: 'sibling', step: 'rules' }, { skillId: 'primary', step: 'session_include' }];
        const { execute } = home(() => ({ ok: true, result: { skillIds: ['primary', 'sibling'], includedInSessionId: null, incomplete } }));
        expect(await installSkills(execute, { source: POINTER })).toMatchObject({ skillIds: ['primary', 'sibling'], incomplete });
    });

    it('repairs only missing rules and never drops an outstanding step from another authority', async () => {
        const { execute, calls } = home(() => ({ ok: true, result: { ok: true, revision: 2,
            items: [{ skillId: 'sibling', previous: [], rules: [] }] } }));
        expect(await retrySkillInstallRules(execute, {
            ok: true, skillIds: ['primary', 'sibling'], rulesMissing: ['sibling'],
            incomplete: [{ skillId: 'sibling', step: 'rules' }, { skillId: 'primary', step: 'session_include' }],
        })).toMatchObject({ skillIds: ['primary', 'sibling'], rulesMissing: [], incomplete: [{ skillId: 'primary', step: 'session_include' }] });
        expect(calls.map(call => call.actionId)).toEqual(['skills.rules.set']);
    });

    it('installs exactly the version the details read, and sends no Where when the pick is untouched', async () => {
        const { execute, calls } = home(() => ({ ok: true, result: { skillIds: ['sk_1'], includedInSessionId: null } }));
        await expect(installSkills(execute, { source: POINTER })).resolves.toEqual({ ok: true, skillIds: ['sk_1'], rulesMissing: [], incomplete: [] });
        expect(calls).toEqual([{ actionId: 'skills.install', input: { source: POINTER } }]);
    });

    it('carries the changed Where as the replace change', async () => {
        const { execute, calls } = home(() => ({ ok: true, result: { skillIds: ['sk_1'], includedInSessionId: null } }));
        await installSkills(execute, { source: POINTER, where: RULES_CHANGE });
        expect(calls[0]!.input).toEqual({ source: POINTER, where: RULES_CHANGE });
    });

    it('reports a skill whose rules were not written, and the retry writes only that skill’s rules', async () => {
        const { execute, calls } = home((actionId) => actionId === 'skills.install'
            ? { ok: true, result: { skillIds: ['sk_1'], includedInSessionId: null, incomplete: [{ skillId: 'sk_1', step: 'rules' }] } }
            : { ok: true, result: SkillsRulesSetOutputV1Schema.parse({ ok: true, revision: 1,
                items: [{ skillId: 'sk_1', previous: [], rules: [] }] }) });
        const outcome = await installSkills(execute, { source: POINTER });
        expect(outcome).toEqual({ ok: true, skillIds: ['sk_1'], rulesMissing: ['sk_1'], incomplete: [{ skillId: 'sk_1', step: 'rules' }] });
        await expect(retrySkillRules(execute, { skillId: 'sk_1', change: RULES_CHANGE })).resolves.toMatchObject({ ok: true });
        expect(calls.map((call) => call.actionId)).toEqual(['skills.install', 'skills.rules.set']);
        expect(calls[1]!.input).toEqual({ items: [{ skillId: 'sk_1' }], change: RULES_CHANGE });
    });

    it('keeps rules-only retry incomplete on an inner refusal, malformed output, or missing acknowledged identity', async () => {
        for (const result of [{ ok: false, code: 'settings_conflict' }, { ok: true },
            { ok: true, revision: 1, items: [{ skillId: 'another-skill', previous: [], rules: [] }] }]) {
            const { execute } = home(() => ({ ok: true, result }));
            await expect(retrySkillRules(execute, { skillId: 'sk_1', change: RULES_CHANGE })).resolves.toMatchObject({ ok: false });
        }
    });

    it('keeps the terminal content failure and created identity when a batch stops after a content acknowledgment', async () => {
        const { execute } = home(() => ({ ok: false, error: 'rules write failed', errorCode: 'skill_rules_write_failed',
            details: { skillIds: ['sk_2'], incomplete: [{ skillId: 'sk_2', step: 'rules' }] } }));
        await expect(installSkills(execute, { source: POINTER })).resolves.toMatchObject({ ok: false, error: 'skill_rules_write_failed', skillIds: ['sk_2'], rulesMissing: ['sk_2'], incomplete: [{ skillId: 'sk_2', step: 'rules' }] });
    });
});

describe('previewSkillInstall (From a link)', () => {
    it('carries the real upload owner’s separate same-name item notice through the strict preview reader', async () => {
        const { createSkillInstallActionHarness } = await import('@/dev/testkit/harness/skillInstallActionHarness');
        const { skillFileFromBytesV1 } = await import('@happier-dev/protocol/prompts/library/skills/skillZipV1');
        const harness = createSkillInstallActionHarness();
        const source = (instructions: string) => ({ kind: 'upload' as const, files: [skillFileFromBytesV1(
            'SKILL.md', new TextEncoder().encode(`---\nname: meeting-notes\n---\n${instructions}`), 0o644,
        )] });
        await installSkills(harness.execute, { source: source('Original instructions') });
        const same = await previewSkillInstall(harness.execute, source('Original instructions'));
        expect(same).toMatchObject({ ok: true, items: [{ inLibrary: 'skill-1' }] });
        expect(same).not.toHaveProperty('items.0.sameNameInLibrary');
        const changed = await previewSkillInstall(harness.execute, source('Different instructions'));
        expect(changed).toMatchObject({ ok: true, items: [{ name: 'meeting-notes', sameNameInLibrary: true }] });
        expect(changed).not.toHaveProperty('items.0.inLibrary');
        expect(harness.artifacts.size).toBe(1);
        expect(await installSkills(harness.execute, { source: source('Different instructions') }))
            .toMatchObject({ ok: true, skillIds: ['skill-2'] });
        expect(harness.artifacts.size).toBe(2);
    });

    it('retains digest pins for index previews through the existing install source carrier', async () => {
        const { SKILL_ACTION_INPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1');
        const source = { kind: 'link' as const, url: 'https://skills.example.test/.well-known/skills/index.json' };
        const provenance = { kind: 'wellKnown' as const, indexUrl: source.url, name: 'code-review',
            digest: `sha256:${'a'.repeat(64)}`, publishedDigest: `sha256:${'b'.repeat(64)}` };
        const item = { path: 'code-review', name: 'code-review', description: null, files: [], trust: 'text_only',
            cost: { descriptionTokens: 0, bodyTokens: 1 }, provenance };
        const { execute, calls } = home((_actionId, input) => (input as { dryRun?: boolean }).dryRun
            ? { ok: true, result: { items: [item] } } : { ok: true, result: { skillIds: ['review'], includedInSessionId: null } });
        const preview = await previewSkillInstall(execute, source);
        if (!preview.ok) throw new Error(preview.error);
        await installSkills(execute, { source: preview.source });
        expect(SKILL_ACTION_INPUT_SCHEMAS_V1['skills.install'].parse(calls[1]!.input).source)
            .toEqual({ ...source, refs: [provenance] });
    });

    it('retains every reviewed repository pin from a multi-origin link through the install schema', async () => {
        const { SkillInstallPreviewV1Schema, SKILL_ACTION_INPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1');
        const source = { kind: 'link' as const, url: 'https://example.test/marketplace.json' };
        const items = ['first', 'second'].map((name, index) => SkillInstallPreviewV1Schema.parse({
            path: `skills/${name}`, name, description: null, files: [], trust: 'text_only', cost: { descriptionTokens: 0, bodyTokens: 1 },
            provenance: { kind: 'link', url: source.url, ref: { kind: 'gitTree', repo: `https://github.com/fixture/${name}`,
                path: `skills/${name}`, commit: String(index + 1).repeat(40), treeSha: 'a'.repeat(40) } },
        }));
        const { execute, calls } = home((_actionId, input) => (input as { dryRun?: boolean }).dryRun
            ? { ok: true, result: { items } } : { ok: true, result: { skillIds: ['first', 'second'], includedInSessionId: null } });
        const preview = await previewSkillInstall(execute, source);
        if (!preview.ok) throw new Error(preview.error);
        await installSkills(execute, { source: preview.source });
        const consumed = SKILL_ACTION_INPUT_SCHEMAS_V1['skills.install'].parse(calls[1]!.input);
        expect(consumed.source).toEqual({ ...source, refs: items.map(item => item.provenance.kind === 'link' ? item.provenance.ref : null) });
    });

    it('reports an unusable link preview instead of falling back to an unpinned Add', async () => {
        const { execute } = home(() => ({ ok: true, result: { items: [{ path: '', name: 'sample', description: null, files: [],
            trust: 'text_only', cost: { descriptionTokens: 0, bodyTokens: 1 }, provenance: { kind: 'upload', importedAt: 1 } }] } }));
        expect(await previewSkillInstall(execute, { kind: 'link', url: 'https://example.test/skills.git' }))
            .toEqual({ ok: false, error: 'skill_preview_pin_missing' });
    });

    it('keeps the registry owner\'s typed failure so the link can say "try again at" instead of a generic error', async () => {
        const { execute } = home(() => ({ ok: false, errorCode: 'rate_limited', error: 'rate_limited',
            details: { registryStatus: { state: 'rate_limited', retryAt: 1_791_938_301_000 } } }));
        await expect(previewSkillInstall(execute, { kind: 'link', url: 'https://github.com/anthropics/skills' })).resolves.toEqual({
            ok: false, error: 'rate_limited', status: { state: 'rate_limited', retryAt: 1_791_938_301_000 } });
    });
});
