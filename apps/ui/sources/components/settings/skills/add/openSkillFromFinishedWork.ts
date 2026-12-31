import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { SkillNameV1Schema, writeSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { SKILL_DRAFT_FRONTMATTER } from '../detail/skillDraftTemplate';
import { skillHref } from '../skillsCollectionModel';

export type SkillFromWorkRefusal =
    'work_unavailable' | 'work_read_only' | 'account_unavailable' | 'no_portable_text' | 'editor_unavailable';

export type OpenSkillFromWorkResult =
    | Readonly<{ kind: 'opened' }>
    | Readonly<{ kind: 'unavailable'; reason: SkillFromWorkRefusal }>;

export type OpenSkillFromWork = (selectedMessages: readonly string[]) => Promise<OpenSkillFromWorkResult>;

/** A Skill is saved with the Account that is open: work of another Home can't become one from here. */
export function canSaveSkillFor(lifetime: ServerAccountScopeLifetime | null | undefined): lifetime is ServerAccountScopeLifetime {
    return lifetime?.isCurrent() === true
        && areServerAccountScopesEqual(lifetime.scope, captureActiveServerAccountScopeLifetime()?.scope);
}

/** The person chose these words and reads them in the unsaved editor; only keys are taken out. */
function workText(text: string | null | undefined): string {
    return redactBugReportSensitiveText(text ?? '').trim();
}

/** Opens the Skill editor, unsaved, on the name and goal of finished work and what the person chose from it. */
export async function openSkillFromFinishedWork(input: Readonly<{
    title: string | null;
    goal?: string | null;
    selectedMessages: readonly string[];
    lifetime: ServerAccountScopeLifetime | null;
    push: (href: string) => void;
}>): Promise<OpenSkillFromWorkResult> {
    const { lifetime } = input;
    if (!canSaveSkillFor(lifetime)) return { kind: 'unavailable', reason: 'account_unavailable' };
    const title = workText(input.title);
    const goal = workText(input.goal);
    const messages = input.selectedMessages.map(workText);
    // Unnamed work goes by its first request: chosen, that says it once.
    const heading = title && !messages.some(message => message.startsWith(title)) ? `# ${title}` : '';
    const body = [heading, goal, ...messages].filter(Boolean).join('\n\n');
    if (!body) return { kind: 'unavailable', reason: 'no_portable_text' };
    const name = SkillNameV1Schema.safeParse(title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
    const text = writeSkillFrontmatterV1(`${SKILL_DRAFT_FRONTMATTER}${body}\n`, {
        ...(name.success ? { name: name.data } : {}),
        ...(goal || title ? { description: goal || title } : {}),
    });
    if (text === null) return { kind: 'unavailable', reason: 'no_portable_text' };

    const editor = await import('./openSkillAddModal').catch(() => null);
    if (!editor) return { kind: 'unavailable', reason: 'editor_unavailable' };
    if (!canSaveSkillFor(lifetime)) return { kind: 'unavailable', reason: 'account_unavailable' };
    editor.openSkillAddModal({
        modeKey: 'write',
        initialWriteDraft: { text, scope: lifetime.scope },
        onAdded: id => input.push(skillHref(id)),
    });
    return { kind: 'opened' };
}
