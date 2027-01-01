import * as React from 'react';
import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import type { DraftSource } from '@/components/profiles/draftSource';
import { projectRunPresetSetup, runDraftName } from '@/components/workflows/run/projectRunSetup';
import { useRunDraftSource } from '@/components/workflows/run/useRunDraftSource';
import { projectPresetEditorSetup, projectSessionStartPresetEditorSetup } from './projectPresetEditorSetup';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { useSession } from '@/sync/store/hooks';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { isBuiltInAiLaunchProfileV1, isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { ProfileLegacyCloneSourceV1, ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';

import { createEmptyCustomProfile, duplicateProfileDraftForEdit } from '@/sync/domains/profiles/profileMutations';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { getBuiltInProfile } from '@/sync/domains/profiles/profileUtils';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useProfileCatalog } from '@/sync/store/useProfileCatalog';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

type EditorDraft = Readonly<{ status: 'ready'; profile: AiLaunchProfile; secretBindings?: ProfileRecordV1['secretBindings']; legacyCloneSource?: ProfileLegacyCloneSourceV1; folderChanged?: boolean; sourcePresetName?: string; removed?: readonly PortableStartOmissionV1[]; madeFrom?: DraftSource }>
    | Readonly<{ status: 'migration'; profile: Exclude<AiLaunchProfile, { v: typeof import('@happier-dev/protocol/profiles/v2/schema').SESSION_PRESET_BODY_VERSION }>; sourceRevision?: number }>
    | Readonly<{ status: 'loading' | 'idle' | 'discarded' }>
    | Readonly<{ status: 'unavailable'; reason: string }>;

/** Capture a detached draft once its source is authoritative; refreshes never replace user edits. */
export function useLaunchProfileEditorDraft(options: Readonly<{
    enabled: boolean;
    cloneFrom: string | null;
    fromDraftId?: string | null;
    fromSessionId?: string | null;
    fromRunId?: string | null;
    scope?: ServerAccountScope | null;
    saveAsBuiltin?: boolean;
}>) {
    const focusedScope = useAccountSettingsScope(options.scope === undefined);
    const scope = options.scope === undefined ? focusedScope : options.scope;
    const key = JSON.stringify([scope?.serverId, scope?.accountId, options.enabled, options.cloneFrom, options.fromDraftId, options.fromSessionId, options.fromRunId, options.saveAsBuiltin]);
    const [captured, setCaptured] = React.useState<{ key: string; draft: EditorDraft }>(() => ({ key, draft: { status: 'loading' } }));
    const needsSource = captured.key !== key || !['ready', 'idle', 'discarded'].includes(captured.draft.status);
    const sessionId = scope && options.fromSessionId && needsSource ? options.fromSessionId : '';
    const session = useSession(sessionId, scope?.serverId);
    // After a reload only the Session's list row is here, and a row doesn't carry how the Session started.
    const hydration = useHydrateSession(sessionId, 'profiles.draftFromSession', { serverId: scope?.serverId, hydrateMessages: false });
    const run = useRunDraftSource(scope && options.fromRunId && needsSource ? options.fromRunId : null, scope);
    const projection = useProfileCatalog(scope, { enabled: needsSource && !options.fromSessionId && !options.fromRunId });
    const catalog = projection?.catalog;
    const profiles = useHomeAiLaunchProfiles(scope);
    const composer = scope && options.fromDraftId
        ? readNewSessionDraftFromRepository({ scope, draftId: options.fromDraftId }) : null;
    const sourceId = composer?.selectedProfileId ?? options.cloneFrom;
    const source = sourceId ? profiles.find(profile => profile.id === sourceId) ?? readBuiltInSessionPreset(sourceId) ?? getBuiltInProfile(sourceId) : null;
    const initialize = (resumeMigration = false): EditorDraft => {
        if (!options.enabled) return { status: 'idle' };
        if (!scope) return { status: 'loading' };
        if (options.fromSessionId) {
            const result = projectSessionStartPresetEditorSetup(session, scope.serverId);
            if (result.status === 'ready') return { status: 'ready', profile: { ...createEmptyCustomProfile(), ...result.setup }, removed: result.removed,
                madeFrom: session ? { sessionId: options.fromSessionId, name: getSessionName(session, scope.serverId) } : undefined };
            if (hydration.kind === 'missing') return { status: 'unavailable', reason: 'session-unavailable' };
            return hydration.kind === 'available' ? result : { status: 'loading' };
        }
        if (options.fromRunId) {
            if (!run.detail) return run.failed ? { status: 'unavailable', reason: 'session-unavailable' } : { status: 'loading' };
            const start = projectRunPresetSetup(run.detail, scope);
            return start ? { status: 'ready', profile: { ...createEmptyCustomProfile(), ...start.setup }, removed: start.removed,
                madeFrom: { runId: options.fromRunId, name: runDraftName(run.detail) } } : { status: 'unavailable', reason: 'profile-not-found' };
        }
        if (!sourceId) {
            if (!options.fromDraftId) return { status: 'ready', profile: createEmptyCustomProfile() };
            if (!composer) return { status: 'unavailable', reason: 'profile-not-found' };
            const setup = projectPresetEditorSetup(composer);
            return setup.status === 'supported' ? { status: 'ready', profile: { ...createEmptyCustomProfile(), ...setup.editor?.setup }, folderChanged: setup.editor?.folderChanged }
                : { status: 'unavailable', reason: setup.reason };
        }
        if (!catalog || catalog.status === 'loading') return { status: 'loading' };
        if (catalog.status !== 'ready' || catalog.source !== 'destination') return {
            status: 'unavailable', reason: catalog.status === 'unavailable' ? catalog.reason : 'profile_catalog_unavailable',
        };
        if (!source) return { status: 'unavailable', reason: 'profile-not-found' };
        if (options.saveAsBuiltin && !resumeMigration && !isBuiltInAiLaunchProfileV1(source)) return { status: 'idle' };
        const sourceRow = catalog.records.find(row => row.record.id === source.id);
        const result = duplicateProfileDraftForEdit(source, { copySuffix: t('profiles.copySuffix'),
            sourceRow, artifactsById: projection?.artifactsById });
        if (result.status !== 'draft' && result.reason === 'legacy-creation-unsupported' && !isLaunchProfileV2(source))
            return { status: 'migration', profile: source, sourceRevision: sourceRow?.revision };
        if (composer && result.status === 'draft' && isLaunchProfileV2(result.profile)) {
            const setup = projectPresetEditorSetup(composer, result.profile);
            return setup.status === 'supported' ? { status: 'ready',
                profile: { ...result.profile, ...setup.editor?.setup, name: '' }, secretBindings: result.secretBindings,
                legacyCloneSource: result.legacyCloneSource, folderChanged: setup.editor?.folderChanged, sourcePresetName: source.name } : { status: 'unavailable', reason: setup.reason };
        }
        return result.status === 'draft' ? { status: 'ready', profile: result.profile, secretBindings: result.secretBindings,
            legacyCloneSource: result.legacyCloneSource }
            : { status: 'unavailable', reason: result.reason };
    };
    React.useEffect(() => {
        if (captured.key === key && ['ready', 'idle', 'discarded'].includes(captured.draft.status)) return;
        const draft = initialize(captured.key === key && captured.draft.status === 'migration');
        // A migration's catalog refresh must retain the pending copy intent until its new source arrives.
        if (captured.key === key && captured.draft.status === 'migration' && draft.status === 'loading') return;
        if (captured.key === key && (draft.status === 'loading' && captured.draft.status === 'loading'
            || draft.status === 'unavailable' && captured.draft.status === 'unavailable'
                && draft.reason === captured.draft.reason
            || draft.status === 'migration' && captured.draft.status === 'migration'
                && draft.profile.id === captured.draft.profile.id && draft.sourceRevision === captured.draft.sourceRevision
                && draft.profile.artifactId === captured.draft.profile.artifactId
                && draft.profile.revision?.headerVersion === captured.draft.profile.revision?.headerVersion
                && draft.profile.revision?.bodyVersion === captured.draft.profile.revision?.bodyVersion)) return;
        setCaptured({ key, draft });
    }, [captured, key, catalog, composer, session, hydration.kind, run.detail, run.failed, source, sourceId, projection?.artifactsById]);
    const discard = React.useCallback(() => setCaptured({ key, draft: { status: 'discarded' } }), [key]);
    return { draft: captured.key === key ? captured.draft : { status: 'loading' } as const, discard, retrySource: options.fromRunId ? run.retry : hydration.retry };
}
