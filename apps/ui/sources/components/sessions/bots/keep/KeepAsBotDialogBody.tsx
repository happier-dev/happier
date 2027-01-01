import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionBotFaceV1, type SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/sessionDirectoryV1';

import { useSessionComputer } from '@/components/sessions/agents/presentation/useSessionComputer';
import { useSessionFollowing } from '@/components/sessions/follow/useSessionFollowing';
import { selectSessionInstructionsRef } from '@/components/sessions/work/useSessionInstructionsSource';
import { useProjectNameOnPage } from '@/hooks/projects/projectNameOnPage';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readSessionListRenderableSharedMetadata } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { sessionCrewName } from '@/utils/sessions/sessionCrewNames';
import { getSessionAvatarId, getSessionName } from '@/utils/sessions/sessionUtils';

import { applyBotFacePickerGesture, surpriseBotFaceShape } from '../BotFacePicker';
import type { KeepAsBotDialogProps } from './KeepAsBotDialog';
import { KeepAsBotView, type KeepAsBotFact } from './KeepAsBotView';

/** Only what this chat really has: a part it doesn't have isn't named. */
function useKeptFacts(sessionId: string, serverId: string): readonly KeepAsBotFact[] {
    const session = useSession(sessionId, serverId);
    const { ownerMetadata, projectRead, projectSelection } = useSessionManagedDefaults({ session, serverId });
    const ownFolder = ownerMetadata && readSessionDirectoryKind(ownerMetadata) !== 'managed' ? ownerMetadata.path : null;
    const placeName = useProjectNameOnPage({ project: projectSelection.project, path: ownFolder, sourceName: projectRead.data?.source?.name });
    const inProject = Boolean(projectSelection.project);
    const roles = React.useMemo(() => readSessionRolesV1(ownerMetadata), [ownerMetadata]);
    const hasInstructions = React.useMemo(() => selectSessionInstructionsRef(ownerMetadata).ref !== null, [ownerMetadata]);
    const followingEnabled = useFeatureEnabled('sessions.following', { scopeKind: 'spawn', serverId });
    const following = useSessionFollowing({ serverId, sessionId }, followingEnabled).projection;
    const follows = following !== null && following.sources.length + following.rules.length > 0;
    return React.useMemo(() => {
        const crewName = sessionCrewName(roles);
        const rows = roles?.crew?.rows ?? [];
        return [
            ...(hasInstructions ? [{ icon: 'file-text', text: t('bots.keep.instructions') } as const] : []),
            ...(placeName ? [{ icon: 'folder', text: inProject ? t('bots.keep.project', { name: placeName }) : t('bots.keep.folder', { name: placeName }) } as const] : []),
            ...(rows.length > 0 ? [{ icon: 'users', text: crewName ? t('bots.keep.crew', { name: crewName })
                : rows.some(row => row.as === 'session') ? t('bots.keep.ownCrew') : t('bots.keep.subagents') } as const] : []),
            ...(follows ? [{ icon: 'bell', text: t('bots.keep.follows') } as const] : []),
        ];
    }, [follows, hasInstructions, inProject, placeName, roles]);
}

export function KeepAsBotDialogBody(props: KeepAsBotDialogProps & CustomModalInjectedProps) {
    const { session, sessionId, serverId, onKeep, onClose } = props;
    // A chat kept from a list may never have been opened on this device.
    useHydrateSession(sessionId, 'keepAsBot', { serverId, hydrateMessages: false });
    const facts = useKeptFacts(sessionId, serverId);
    const { name: computerName, waits: computerWaits } = useSessionComputer(sessionId, serverId);
    const [chatName] = React.useState(() => getSessionName(session, serverId));
    const seed = getSessionAvatarId(session, serverId);
    const savedFace = React.useMemo(() => readSessionBotFaceV1(readSessionListRenderableSharedMetadata(session)?.botFace), [session]);
    const [face, setFace] = React.useState<SessionBotFaceV1 | null>(null);
    const [pending, setPending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    // Held: the window draws its footer again only when something in it changed.
    const keep = React.useCallback(async (typed: string) => {
        const name = typed.trim();
        setPending(true);
        setProblem(null);
        try {
            await onKeep({ ...(name && name !== chatName ? { name } : {}), ...(face ? { face } : {}) });
        } catch (error) {
            setPending(false);
            setProblem(error instanceof HappyError ? error.message : t('errors.unknownError'));
            return;
        }
        onClose();
    }, [chatName, face, onClose, onKeep]);
    return <KeepAsBotView {...props} chatName={chatName} seed={seed} face={face ?? savedFace} facts={facts}
        computerName={computerName} computerWaits={computerWaits} pending={pending} problem={problem}
        onAnotherFace={() => setFace(current => applyBotFacePickerGesture(current ?? savedFace, seed, { kind: 'surprise', shape: surpriseBotFaceShape() }))}
        onKeep={keep} />;
}
