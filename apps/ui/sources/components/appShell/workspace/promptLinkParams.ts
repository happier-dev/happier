import { normalizeImportedComposerText } from '@/components/sessions/composer/normalizeImportedComposerText';

const promptLinkKeys = ['prompt', 'engine', 'model', 'project', 'pr'] as const;
const promptLinkEngineAliases = ['backendTarget', 'backendTargetKey', 'agentType', 'agent'] as const;
export const newSessionRouteKeys = [
    'automation', 'dataId', 'directory',
    'directoryKind', 'draftAccountId', 'draftAfterSend', 'draftId', 'draftOrigin', 'draftServerId', 'machineId',
    'machinePoolId', 'machinePoolOverfull', 'newSessionHostDraftId', 'openMachinePicker', 'path', 'previewMachineId', 'profileId', 'resumeSessionId',
    'secretId', 'secretRequirementResultId', 'secretSessionOnlyId', 'sectionId', 'spawnServerId', 'worktree',
    ...promptLinkKeys, ...promptLinkEngineAliases,
] as const;

export type NewSessionRouteDto = Partial<Record<typeof newSessionRouteKeys[number], string>>;
type RawRouteParams = Readonly<Record<string, unknown>>;
export type PromptLinkOffer = Readonly<{
    text: string;
    removedOffsets: readonly number[];
    engine?: string;
    model?: string;
    project?: string;
    pr?: string;
}>;

function routeString(input: unknown): string | undefined {
    const first = Array.isArray(input) ? input[0] : input;
    if (typeof first === 'string') return first;
    if (typeof first === 'number' && Number.isFinite(first)) return String(first);
    return undefined;
}

function linkString(input: unknown): string | undefined {
    const first = Array.isArray(input) ? input[0] : input;
    return typeof first === 'string' ? first : undefined;
}

export function readPromptLinkTextParam(raw: RawRouteParams): string | undefined {
    return linkString(raw.prompt);
}

export function readNewSessionRouteParams(...carriers: readonly RawRouteParams[]): NewSessionRouteDto {
    const params: NewSessionRouteDto = {};
    for (const raw of carriers) {
        for (const key of newSessionRouteKeys) {
            if (!Object.hasOwn(raw, key)) continue;
            if (raw[key] == null) {
                delete params[key];
                continue;
            }
            const value = key === 'prompt' ? readPromptLinkTextParam(raw) : routeString(raw[key]);
            if (value !== undefined) params[key] = value;
        }
        const model = routeString(raw.model)?.trim() || linkString(raw.modelId)?.trim();
        const project = routeString(raw.project)?.trim() || linkString(raw.repo)?.trim();
        if (model) params.model = model;
        if (project) params.project = project;
    }
    return params;
}

function readImportedPrompt(prompt: string | undefined) {
    if (!prompt) return null;
    const imported = normalizeImportedComposerText(prompt);
    if (!imported.text && imported.removedOffsets.length === 0) return null;
    return imported;
}

export function readNewSessionPromptLinkOffer(params: NewSessionRouteDto): PromptLinkOffer | null {
    const imported = readImportedPrompt(params.prompt);
    if (!imported) return null;
    return {
        ...imported,
        engine: params.engine?.trim() || promptLinkEngineAliases.map(key => params[key]?.trim()).find(Boolean),
        model: params.model,
        project: params.project,
        pr: params.pr?.trim(),
    };
}

/** A mounted host carries the normalized offer separately from its picker params. */
export function omitNewSessionPromptLinkParams(params: NewSessionRouteDto): NewSessionRouteDto {
    const remaining = { ...params };
    for (const key of [...promptLinkKeys, ...promptLinkEngineAliases]) delete remaining[key];
    return remaining;
}

export function readPromptLinkOffer(raw: RawRouteParams, destination: 'newSession' | 'session'): PromptLinkOffer | null {
    return destination === 'session'
        ? readImportedPrompt(readPromptLinkTextParam(raw))
        : readNewSessionPromptLinkOffer(readNewSessionRouteParams(raw));
}
