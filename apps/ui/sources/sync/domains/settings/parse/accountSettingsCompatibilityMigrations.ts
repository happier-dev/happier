import {
    classifyLegacyVoiceCredentialCandidateV1,
    listLegacyVoiceCredentialMigrationCandidatesV1,
} from '@happier-dev/protocol/voice/realtime/providerSettings';
import { SessionTmuxMachineOverrideSchema, TRANSCRIPT_MESSAGE_TIMESTAMP_DISPLAY_MODE_VALUES } from '@happier-dev/protocol/account/settings/accountSettings';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import {
    buildAgentUniverseBackendTargetKey,
    listExecutableAgentUniverseIds,
} from '@/agents/catalog/agentUniverse';
import { PERMISSION_MODE_OPTIONS, isPermissionMode, type PermissionMode } from '@/sync/domains/permissions/permissionTypes';

import { PredecessorVoiceCredentialBindingV1Schema } from '../voiceCredentialBindingCompatibility';
import { VOICE_LEGACY_CREDENTIAL_RECOVERY_MARKER } from '../voiceSettings';
import { migrateAccountFeatureToggles } from './accountSettingsFeatureToggleMigration';
import { normalizeAccountSettingsServerSelection } from './accountSettingsServerSelectionNormalization';
import { areAccountSettingsJsonValuesEqual } from '../accountSettingsStructuralEquality';

const PREDECESSOR_VOICE_CREDENTIAL_BINDING_READ_SCHEMA = createStoredReadSchema(PredecessorVoiceCredentialBindingV1Schema);
const SESSION_TMUX_BY_MACHINE_ID_READ_SCHEMA = z.record(z.string(), createStoredReadSchema(SessionTmuxMachineOverrideSchema));
const TRANSCRIPT_TIMESTAMP_DISPLAY_MODE_SET = new Set<unknown>(TRANSCRIPT_MESSAGE_TIMESTAMP_DISPLAY_MODE_VALUES);
const PERMISSION_MODE_SET = new Set<string>(PERMISSION_MODE_OPTIONS);

function isNormalizedFeatureToggles(value: unknown, inputSchemaVersion: number): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const entry = record[key];
        if (typeof entry !== 'boolean') return false;
        if (key === 'inbox.friends') return false;
        if (inputSchemaVersion < 7 && key === 'files.editor' && entry === false) return false;
    }
    return true;
}

function ownRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function writePath(root: Record<string, unknown>, path: readonly string[], value: unknown): void {
    let current = root;
    path.forEach((segment, index) => {
        if (index === path.length - 1) {
            current[segment] = value;
            return;
        }
        const child = ownRecord(current[segment]) ?? {};
        current[segment] = child;
        current = child;
    });
}

function deletePath(root: Record<string, unknown>, path: readonly string[]): void {
    let current: Record<string, unknown> | null = root;
    for (let index = 0; index < path.length - 1; index += 1) {
        current = ownRecord(current?.[path[index]!]);
        if (!current) return;
    }
    if (current) delete current[path[path.length - 1]!];
}

function migrateLegacyVoiceSavedSecrets(input: Record<string, unknown>, next: Record<string, unknown>): void {
    const rawVoice = ownRecord(input.voice);
    const voice = ownRecord(next.voice);
    if (!rawVoice || !voice) return;
    const adapters = ownRecord(rawVoice.adapters);
    if (!adapters) return;

    const candidates = listLegacyVoiceCredentialMigrationCandidatesV1(rawVoice.providerId);
    const secrets = Array.isArray(next.secrets) ? [...next.secrets] : [];
    const rawPredecessorBindings: unknown[] = [];
    if (Array.isArray(rawVoice.credentialBindings)) {
        for (let i = 0; i < rawVoice.credentialBindings.length; i += 1) {
            const parsed = PREDECESSOR_VOICE_CREDENTIAL_BINDING_READ_SCHEMA.safeParse(rawVoice.credentialBindings[i]);
            if (parsed.success) rawPredecessorBindings.push(parsed.data);
        }
    }
    const bindings = rawPredecessorBindings.length > 0
        ? rawPredecessorBindings
        : Array.isArray(voice.credentialBindings)
            ? [...voice.credentialBindings]
            : [];
    const bindingIndexByProviderId = new Map<unknown, number>();
    for (let i = 0; i < bindings.length; i += 1) {
        const providerId = ownRecord(bindings[i])?.providerId;
        if (providerId !== undefined && !bindingIndexByProviderId.has(providerId)) {
            bindingIndexByProviderId.set(providerId, i);
        }
    }
    const preservedAdapters: Record<string, unknown> = {};

    for (const candidate of candidates) {
        const classified = classifyLegacyVoiceCredentialCandidateV1({ candidate, rawAdapters: adapters,
            personalSources: secrets, credentialBindings: rawVoice.credentialBindings === undefined
                ? bindings : rawVoice.credentialBindings });
        if (classified.kind === 'absent') continue;
        if (classified.kind === 'unsupported' || classified.kind === 'existing-resource-reference') {
            // Structural Shared provenance cannot retire an inline credential.
            writePath(preservedAdapters, candidate.path, classified.rawSecret);
            if (candidate.canonicalPath) deletePath(voice, candidate.canonicalPath);
            continue;
        }
        if (classified.binding?.credentialBindings.account?.[candidate.slotId]) {
            if (candidate.canonicalPath) deletePath(voice, candidate.canonicalPath);
            continue;
        }
        const secretId = classified.secretId;
        if (classified.kind === 'inline-personal-alias') {
            secrets.push({
                id: secretId,
                name: `Voice: ${candidate.providerId}`,
                kind: 'apiKey',
                encryptedValue: classified.parsedSecret,
                createdAt: 0,
                updatedAt: 0,
            });
        }
        const existingBindingIndex = bindingIndexByProviderId.get(candidate.providerId);
        const current = classified.binding;
        const replacement = {
            providerId: candidate.providerId,
            credentialBindings: {
                ...(current?.credentialBindings ?? {}),
                account: {
                    ...(current?.credentialBindings.account ?? {}),
                    [candidate.slotId]: secretId,
                },
            },
        };
        if (existingBindingIndex !== undefined) {
            bindings[existingBindingIndex] = replacement;
        } else {
            bindingIndexByProviderId.set(candidate.providerId, bindings.length);
            bindings.push(replacement);
        }
        if (candidate.canonicalPath) deletePath(voice, candidate.canonicalPath);
    }

    next.secrets = secrets;
    voice.credentialBindings = bindings;
    if (Object.keys(preservedAdapters).length > 0) {
        voice.adapters = preservedAdapters;
        voice[VOICE_LEGACY_CREDENTIAL_RECOVERY_MARKER] = true;
    } else {
        delete voice.adapters;
        delete voice[VOICE_LEGACY_CREDENTIAL_RECOVERY_MARKER];
    }
    next.voice = voice;
}

export function applyAccountSettingsCompatibilityMigrations<TSettings extends Record<string, unknown>>(params: {
    input: Record<string, unknown>;
    settings: TSettings;
    inputSchemaVersion: number;
    supportedSchemaVersion: number;
}): TSettings {
    const { input, inputSchemaVersion, supportedSchemaVersion } = params;
    let next: Record<string, unknown> | null = null;
    const read = (): Record<string, unknown> => next ?? params.settings;
    const ensureMutable = (): Record<string, unknown> => {
        if (next === null) next = { ...params.settings };
        return next;
    };
    const setField = (key: string, value: unknown): void => {
        const current = read();
        if (Object.prototype.hasOwnProperty.call(current, key) && Object.is(current[key], value)) return;
        ensureMutable()[key] = value;
    };

    const rawVoice = ownRecord(input.voice);
    const hasLegacyVoiceAdapters = ownRecord(rawVoice?.adapters) !== null;
    if (hasLegacyVoiceAdapters && ownRecord(params.settings.voice) !== null) {
        migrateLegacyVoiceSavedSecrets(input, ensureMutable());
    }

    if (read().preferredLanguage === 'zh') {
        setField('preferredLanguage', 'zh-Hans');
    }

    const currentForSelection = read();
    const hasSelectionKind = Object.hasOwn(currentForSelection, 'serverSelectionActiveTargetKind');
    const hasSelectionId = Object.hasOwn(currentForSelection, 'serverSelectionActiveTargetId');
    if (hasSelectionKind || hasSelectionId) {
        const kind = currentForSelection.serverSelectionActiveTargetKind;
        const id = currentForSelection.serverSelectionActiveTargetId;
        const alreadyNormalized = (kind === 'server' || kind === 'group')
            ? (typeof id === 'string' && id.trim().length > 0)
            : (kind === null && id === null);
        if (!alreadyNormalized) {
            const selectionInput: Record<string, unknown> = {};
            if (hasSelectionKind) selectionInput.serverSelectionActiveTargetKind = kind;
            if (hasSelectionId) selectionInput.serverSelectionActiveTargetId = id;
            const normalizedSelection = normalizeAccountSettingsServerSelection(selectionInput);
            setField('serverSelectionActiveTargetKind', normalizedSelection.serverSelectionActiveTargetKind);
            setField('serverSelectionActiveTargetId', normalizedSelection.serverSelectionActiveTargetId);
        }
    }

    const hasMachineSearch = 'useMachinePickerSearch' in input;
    const hasPathSearch = 'usePathPickerSearch' in input;
    if (!hasMachineSearch && !hasPathSearch && 'usePickerSearch' in input) {
        // The 0.2 choice holds both ways: an explicit false keeps search off even where the current
        // default turns it on (machine pickers).
        if (typeof input.usePickerSearch === 'boolean') {
            setField('useMachinePickerSearch', input.usePickerSearch);
            setField('usePathPickerSearch', input.usePickerSearch);
        }
    }

    if (!('sessionUseTmux' in input) && 'terminalUseTmux' in input) {
        if (typeof input.terminalUseTmux === 'boolean') setField('sessionUseTmux', input.terminalUseTmux);
    }
    if (!('sessionTmuxSessionName' in input) && 'terminalTmuxSessionName' in input) {
        if (typeof input.terminalTmuxSessionName === 'string') setField('sessionTmuxSessionName', input.terminalTmuxSessionName);
    }
    if (!('sessionTmuxIsolated' in input) && 'terminalTmuxIsolated' in input) {
        if (typeof input.terminalTmuxIsolated === 'boolean') setField('sessionTmuxIsolated', input.terminalTmuxIsolated);
    }
    if (!('sessionTmuxTmpDir' in input) && 'terminalTmuxTmpDir' in input) {
        const value = input.terminalTmuxTmpDir;
        if (value === null || typeof value === 'string') setField('sessionTmuxTmpDir', value);
    }
    if (!('sessionTmuxByMachineId' in input) && 'terminalTmuxByMachineId' in input) {
        const parsed = SESSION_TMUX_BY_MACHINE_ID_READ_SCHEMA.safeParse(input.terminalTmuxByMachineId);
        if (parsed.success) setField('sessionTmuxByMachineId', parsed.data);
    }
    if (!('sessionMessageSendMode' in input) && 'messageSendMode' in input) {
        const mode = input.messageSendMode;
        if (mode === 'agent_queue' || mode === 'interrupt' || mode === 'server_pending') {
            setField('sessionMessageSendMode', mode);
        }
    }

    if (input.sessionBusySteerSendPolicy === 'queue_for_review') {
        setField('sessionBusySteerSendPolicy', 'server_pending');
    }

    if (!Object.prototype.hasOwnProperty.call(input, 'transcriptMessageTimestampDisplayMode')) {
        if ('transcriptMessageTimestampsEnabled' in input && input.transcriptMessageTimestampsEnabled === true) {
            setField('transcriptMessageTimestampDisplayMode', 'always');
        }
    } else if (!TRANSCRIPT_TIMESTAMP_DISPLAY_MODE_SET.has(read().transcriptMessageTimestampDisplayMode)) {
        setField('transcriptMessageTimestampDisplayMode', 'hover_web_hidden_mobile');
    }

    if (!('sessionDefaultPermissionModeByTargetKey' in input)) {
        const currentByTargetKey = read().sessionDefaultPermissionModeByTargetKey;
        const byTargetKey = currentByTargetKey && typeof currentByTargetKey === 'object'
            ? { ...(currentByTargetKey as Record<string, PermissionMode>) }
            : {};
        const legacyByAgent = input.sessionDefaultPermissionModeByAgent;
        if (legacyByAgent && typeof legacyByAgent === 'object' && !Array.isArray(legacyByAgent)) {
            for (const agentId of listExecutableAgentUniverseIds()) {
                const raw = (legacyByAgent as Record<string, unknown>)[agentId];
                if (isPermissionMode(raw)) {
                    if (!PERMISSION_MODE_SET.has(raw)) continue;
                    byTargetKey[buildAgentUniverseBackendTargetKey(agentId)] = raw;
                }
            }
        }
        if (typeof input.lastUsedPermissionMode === 'string') {
            const parsed = parsePermissionIntentAlias(input.lastUsedPermissionMode);
            if (parsed) {
                const seededMode: PermissionMode = parsed === 'plan' ? 'read-only' : parsed;
                const resolvedSeededMode: PermissionMode = PERMISSION_MODE_SET.has(seededMode) ? seededMode : 'default';
                for (const to of listExecutableAgentUniverseIds()) {
                    byTargetKey[buildAgentUniverseBackendTargetKey(to)] = resolvedSeededMode;
                }
            }
        }
        if (!areAccountSettingsJsonValuesEqual(byTargetKey, currentByTargetKey)) {
            ensureMutable().sessionDefaultPermissionModeByTargetKey = byTargetKey;
        }
    }

    if (!('newSessionDefaultPersistenceModeByTargetKeyV1' in input)) {
        const currentByTargetKey = read().newSessionDefaultPersistenceModeByTargetKeyV1;
        const byTargetKey = currentByTargetKey && typeof currentByTargetKey === 'object'
            ? { ...(currentByTargetKey as Record<string, 'direct' | 'persisted'>) }
            : {};
        const legacyByAgent = input.newSessionDefaultPersistenceModeByAgentV1;
        if (legacyByAgent && typeof legacyByAgent === 'object' && !Array.isArray(legacyByAgent)) {
            for (const agentId of listExecutableAgentUniverseIds()) {
                const raw = (legacyByAgent as Record<string, unknown>)[agentId];
                if (raw === 'direct' || raw === 'persisted') {
                    byTargetKey[buildAgentUniverseBackendTargetKey(agentId)] = raw;
                }
            }
        }
        if (!areAccountSettingsJsonValuesEqual(byTargetKey, currentByTargetKey)) {
            ensureMutable().newSessionDefaultPersistenceModeByTargetKeyV1 = byTargetKey;
        }
    }

    if (inputSchemaVersion < 4 && !Object.prototype.hasOwnProperty.call(input, 'sessionThinkingInlinePresentation') && read().sessionThinkingDisplayMode === 'inline') {
        setField('sessionThinkingInlinePresentation', 'full');
    }

    if (inputSchemaVersion < 5 && !Object.prototype.hasOwnProperty.call(input, 'sessionThinkingInlineChrome')) {
        setField('sessionThinkingInlineChrome', 'card');
    }

    if (
        inputSchemaVersion < 7
        && Object.prototype.hasOwnProperty.call(input, 'filesDiffPresentationStyle')
        && read().filesDiffPresentationStyle === 'split'
    ) {
        setField('filesDiffPresentationStyle', 'unified');
    }

    // The tab-bar blur preference was generalized into a single "glass surfaces"
    // control governing every floating glass panel (tab bar, jump-to-bottom, …).
    if (!('glassBlurEnabled' in input) && 'tabBarBlurEnabled' in input) {
        if (typeof input.tabBarBlurEnabled === 'boolean') setField('glassBlurEnabled', input.tabBarBlurEnabled);
    }
    if (!('glassBlurIntensity' in input) && 'tabBarBlurIntensity' in input) {
        const intensity = input.tabBarBlurIntensity;
        if (intensity === 'light' || intensity === 'regular' || intensity === 'strong') {
            setField('glassBlurIntensity', intensity);
        }
    }

    const currentForToggles = read();
    const hasFeatureToggles = Object.prototype.hasOwnProperty.call(currentForToggles, 'featureToggles');
    const currentFeatureToggles = currentForToggles.featureToggles;
    if (!hasFeatureToggles || !isNormalizedFeatureToggles(currentFeatureToggles, inputSchemaVersion)) {
        const migratedFeatureToggles = migrateAccountFeatureToggles({
            featureToggles: currentFeatureToggles,
            inputSchemaVersion,
            supportedSchemaVersion,
        });
        if (!hasFeatureToggles || !areAccountSettingsJsonValuesEqual(migratedFeatureToggles, currentFeatureToggles)) {
            ensureMutable().featureToggles = migratedFeatureToggles;
        }
    }

    // Legacy Voice ingress mutates nested compatibility carriers. It must still
    // pass the canonical parser even when the original nested reference survives.
    if (next === null) {
        return params.settings;
    }
    return !hasLegacyVoiceAdapters && areAccountSettingsJsonValuesEqual(next, params.settings)
        ? params.settings
        : next as TSettings;
}
