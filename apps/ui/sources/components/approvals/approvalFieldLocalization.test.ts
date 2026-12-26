import { afterAll, expect, it } from 'vitest';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { readBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import { nameApprovalReferenceLabel, presentRequestFields, toSharedFieldRow } from './approvalFieldRows';
import { describeApprovalRequestFields } from './approvalFieldValues';
import fixtures from './approvalFieldLocalization.fixtures.json';

// These words match English only when the field owner supplies German copy explicitly.
const authoredGermanCognates = new Set(['Browser', 'Definition', 'Domain', 'Hostname', 'MCP server', 'Push', 'Start', 'Tool', 'Workflow']);

const sameInGerman = new Set([
    'Agent', 'App', 'Board', 'Branch', 'Commit', 'Controller', 'Home', 'ID', 'Name', 'Phase', 'Plugin', 'Port', 'Prompt',
    'Provider', 'Repository', 'Revision', 'Session', 'Skills', 'Standard', 'Status', 'Team', 'Terminal', 'Token', 'URL', 'Version', 'Website',
]);

// The optional third entry records the exact English fallbacks left by the catalog audit.
// A word on the backlog can only recur at the same path of the same Action.
const table: readonly (readonly unknown[])[] = fixtures;
const requests = table.map(([id, input, knownEnglish]) => {
    const spec = typeof id === 'string' ? findActionSpec(id) : undefined;
    if (!spec) throw new Error(`Unknown approval fixture: ${id}`);
    const actionArgs = spec.inputSchema.parse(input);
    const optionPaths = new Set(resolveEffectiveActionInputFields(spec, actionArgs, { includeHidden: true })
        .filter(field => field.options?.length).map(field => field.path));
    return { actionId: spec.id, actionArgs, optionPaths, knownEnglish };
});

function readApprovalWords(request: typeof requests[number]): ReadonlyMap<string, string> {
    const words = new Map<string, string>();
    const presentation = presentRequestFields(describeApprovalRequestFields(request), request, null, null);
    for (const row of presentation.rows) {
        if (row.kind === 'unrepresentable' || row.kind === 'value' && row.technical) continue;
        const field = toSharedFieldRow(row, null, false, request.actionId);
        words.set(row.path, nameApprovalReferenceLabel(field.label, field.kind === 'value' ? field.source?.reference : undefined));
        if (field.kind === 'value' && row.kind === 'value'
            && (row.selectedOptions || request.optionPaths.has(row.path) || row.valueFormat === 'boolean')) {
            words.set(row.path + ':choice', field.value);
        }
        if (field.kind === 'entries' && row.kind === 'value') {
            const readable = row.entries?.filter(entry => !entry.technical && entry.value !== null) ?? [];
            let leaf = 0;
            field.entries.forEach((entry, index) => {
                words.set(row.path + ':entry:' + index, nameApprovalReferenceLabel(entry.label, entry.source?.reference));
                const presented = entry.value === null ? undefined : readable[leaf++];
                if (entry.value !== null && (presented?.selectedOptions || presented?.valueFormat === 'boolean')) {
                    words.set(row.path + ':choice:' + index, entry.value);
                }
            });
        }
    }
    return words;
}

afterAll(() => setPreferredLanguageFromSettings('en'));

it('introduces no English fallback in readable German approval fields', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('en');
    const english = requests.map(readApprovalWords);
    setPreferredLanguageFromSettings('de');
    const unexpected = requests.flatMap((request, index) => {
        const { knownEnglish } = request;
        return Array.from(readApprovalWords(request)).flatMap(([path, word]) => {
            if (!/\p{L}/u.test(word) || word !== english[index]?.get(path) || sameInGerman.has(word)) return [];
            if (authoredGermanCognates.has(word) && readBuiltinInputFieldTitle(word, 'de') === word) return [];
            if (knownEnglish && typeof knownEnglish === 'object' && Reflect.get(knownEnglish, path) === word) return [];
            return [`${request.actionId} ${path}: ${word}`];
        });
    });
    expect(unexpected).toEqual([]);
});
