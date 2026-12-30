import { ArtifactActionOutputSchemasV1, type ArtifactActionResultV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, CREW_ARTIFACT_KIND_V1, PROMPT_BUNDLE_ARTIFACT_KIND_V2, PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { isPortableStartAutomation } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import { readTeamArtifactReferenceChoiceV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { BotTemplateSkillV1Schema, projectBotTemplateDraftPublicationV1, type BotTemplateDraftV1, type BotTemplateSkillV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { PromptBundleArtifactHeaderV1Schema, PromptBundleBodyV1Schema, projectPromptBundleActionEntriesV1 } from '@happier-dev/protocol/prompts/library/promptBundleShapeV1';
import { PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import type { RoleInstructionsV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { askForArtifactReferenceChoices } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { portableSetupOmissionLabel } from '@/components/profiles/portableSetupOmissionLabel';
import { t } from '@/text';

type Execution = ReturnType<typeof useMountedActionExecution>;
type ListedArtifact = ArtifactActionResultV1<'artifact.list'>['items'][number];
type Reference = Readonly<{ kind: string; id: string; serverId?: string }>;
type Replacement = 'prompt' | 'skill';
type Omission = Readonly<{ key: string; label: string; name?: string; reference?: Reference; replacement?: Replacement }>;

const replacementKind = { prompt: PROMPT_DOC_ARTIFACT_KIND_V2, skill: PROMPT_BUNDLE_ARTIFACT_KIND_V2 } as const;

function readTitle({ header }: ListedArtifact) {
    return [header.title, header.name].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

async function listArtifacts(execution: Execution, kinds: string[], teamId?: string) {
    const rows: ListedArtifact[] = [];
    let cursor: string | undefined;
    if (kinds.length > 0) do {
        const result = await execution.execute('artifact.list', { kinds, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1,
            ...(teamId ? { sharedWithTeamId: teamId } : {}), ...(cursor ? { cursor } : {}) });
        if (!result.ok) throw result;
        const page = ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result);
        rows.push(...page.items);
        cursor = page.nextCursor;
    } while (cursor && execution.isCurrent());
    return rows;
}

function readReplacement(row: ListedArtifact, team: ArtifactTeamOwner | undefined) {
    const { header, artifactId } = row;
    if (row.availability || (team && !readTeamArtifactReferenceChoiceV1(row))) return [];
    if (header.kind === PROMPT_BUNDLE_ARTIFACT_KIND_V2
        && header.bundleSchemaId !== 'skills.skill_md_v1') return [];
    const title = readTitle(row);
    return title ? [{ id: artifactId, title }] : [];
}

export async function prepareBotTemplateCopy(
    draft: BotTemplateDraftV1, team: ArtifactTeamOwner | undefined, serverId: string, execution: Execution,
) {
    const { content, removed } = projectBotTemplateDraftPublicationV1(draft);
    const { preset, role } = draft.content.startsAs;
    const label = (kind: Replacement) => t(`artifacts.teamReferences.kinds.${kind}`);
    const omissions: Omission[] = [];
    const instructionsByKey = new Map<string, Extract<RoleInstructionsV1[number], { kind: 'reference' }>>();
    for (const kind of removed) {
        const word = portableSetupOmissionLabel(kind);
        if (kind === 'instructions') {
            role.instructions.forEach((entry, index) => {
                if (entry.kind !== 'reference') return;
                const key = `instruction:${index}`;
                const replacement = entry.ref.kind === 'doc' ? 'prompt' : 'skill';
                instructionsByKey.set(key, entry);
                omissions.push({ key, label: label(replacement), replacement,
                    reference: { kind: replacementKind[replacement], id: entry.ref.artifactId, serverId: entry.ref.serverId } });
            });
        } else if (kind === 'approval' && preset.approvalProfileId) {
            omissions.push({ key: kind, label: word,
                reference: { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, id: preset.approvalProfileId } });
        } else if (kind === 'crew' && preset.startsAs?.kind === 'crew') {
            omissions.push({ key: kind, label: word,
                reference: { kind: CREW_ARTIFACT_KIND_V1, id: preset.startsAs.crewId } });
        } else if (kind === 'environment' && preset.extraEnvironmentVariables.length) {
            for (const name of new Set(preset.extraEnvironmentVariables.map(variable => variable.name))) {
                omissions.push({ key: `environment:${name}`, label: word, name });
            }
        } else if (kind === 'automations') {
            [...preset.automations ?? [], ...role.automations ?? []].filter(automation => !isPortableStartAutomation(automation))
                .forEach((automation, index) => omissions.push({ key: `automation:${index}`, label: word, name: automation.display?.name }));
        } else {
            omissions.push({ key: kind, label: word });
        }
    }
    for (const skill of draft.candidates.skills) {
        if (skill.selection === 'private') omissions.push({ key: `skill:${skill.key}`, label: label('skill'),
            name: skill.title, replacement: 'skill' });
    }
    for (const rule of draft.candidates.memoryRules) {
        if (!rule.selected) omissions.push({ key: `memory:${rule.key}`, label: t('botTemplates.fromMemory'), name: rule.text });
    }
    if (!omissions.length) return content;

    const references = omissions.flatMap(({ reference }) =>
        reference && (reference.serverId === undefined || reference.serverId === serverId) ? [reference.kind] : []);
    const replacementKinds = [...new Set(omissions.flatMap(({ replacement }) => replacement ? [replacementKind[replacement]] : []))];
    const visible = await listArtifacts(execution, [...new Set(team ? references : [...references, ...replacementKinds])]);
    if (!execution.isCurrent()) return null;
    const available = team ? await listArtifacts(execution, replacementKinds, team.teamId) : visible;
    if (!execution.isCurrent()) return null;
    const names = new Map(visible.map(row => [JSON.stringify([row.header.kind, row.artifactId]), readTitle(row)]));
    const choices = new Map(replacementKinds.map(kind => [kind,
        available.filter(row => row.header.kind === kind).flatMap(row => readReplacement(row, team))]));
    const selected = await askForArtifactReferenceChoices(omissions.map(({ key, label: word, name, reference, replacement }) => {
        const title = name ?? (reference && (reference.serverId === undefined || reference.serverId === serverId)
            ? names.get(JSON.stringify([reference.kind, reference.id])) : undefined);
        return { key, label: title ? `${word} · ${title}` : word,
            replacements: replacement ? choices.get(replacementKind[replacement]) ?? [] : [] };
    }), { title: t('artifacts.browser.actions.copyTo') }, execution.getSignal());
    if (!selected || !execution.isCurrent()) return null;

    const embeddedInstructions = new Map<RoleInstructionsV1[number], RoleInstructionsV1[number]>();
    const skills = new Map(content.startsAs.skills.map(skill => [skill.key, skill]));
    for (const [index, choice] of selected.entries()) {
        if (!choice) continue;
        const omission = omissions[index]!;
        const result = await execution.execute('artifact.get', { artifactId: choice.id });
        if (!result.ok) throw result;
        const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(result.result);
        if (!artifact || typeof artifact.body !== 'string' || !omission.replacement
            || artifact.header.kind !== replacementKind[omission.replacement]) throw new Error(t('artifacts.teamReferences.invalid'));
        const body: unknown = JSON.parse(artifact.body);
        const instruction = instructionsByKey.get(omission.key);
        if (omission.replacement === 'prompt' && instruction) {
            embeddedInstructions.set(instruction, { kind: 'inline', id: instruction.id, scope: 'session',
                text: PromptDocBodyV1Schema.parse(body).markdown });
        } else if (omission.replacement === 'skill') {
            const header = PromptBundleArtifactHeaderV1Schema.parse(artifact.header);
            const entries = projectPromptBundleActionEntriesV1(PromptBundleBodyV1Schema.parse(body).entries);
            let key = instruction ? omission.key : omission.key.slice('skill:'.length);
            while (skills.has(key)) key += ':skill';
            const skill: BotTemplateSkillV1 = BotTemplateSkillV1Schema.parse({ key, title: header.title,
                bundleSchemaId: header.bundleSchemaId, entries });
            skills.set(key, skill);
        }
    }
    return { ...content, startsAs: { ...content.startsAs, skills: [...skills.values()],
        role: { ...content.startsAs.role, instructions: role.instructions.flatMap(entry =>
            entry.kind === 'inline' ? [entry] : embeddedInstructions.has(entry) ? [embeddedInstructions.get(entry)!] : []) } } };
}
