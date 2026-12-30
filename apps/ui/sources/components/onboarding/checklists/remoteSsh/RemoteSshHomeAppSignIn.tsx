import * as React from 'react';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { adoptCreatedPersonalHomeDescriptor } from '@/components/systemTasks/remoteSshBootstrap/remoteSshBootstrapTask';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { useReversePairingSession } from '@/hooks/auth/useReversePairingSession';
import { getServerProfileById, type ServerProfile } from '@/sync/domains/server/serverProfiles';

export type RemoteSshAppSignInProgress = Readonly<{ taskId: string; home: ServerProfile; pending: boolean }>;

/** Gives one setup task the request for the Home it created, and waits for the existing sign-in to save it. */
export function RemoteSshHomeAppSignIn({ taskId, descriptor, awaitingInput, suggestedName, runner, onProgress }: Readonly<{
    taskId: string;
    descriptor: HomeConnectionDescriptorV1 | null;
    awaitingInput: boolean;
    suggestedName?: string;
    runner: Pick<SystemTaskRunner, 'respond'>;
    onProgress: (progress: RemoteSshAppSignInProgress) => void;
}>): null {
    const [home, setHome] = React.useState<ServerProfile | null | undefined>(undefined);
    const answered = React.useRef(false);
    React.useEffect(() => {
        if (!awaitingInput) return;
        if (!descriptor) {
            setHome(null);
            return;
        }
        const controller = new AbortController();
        void adoptCreatedPersonalHomeDescriptor(descriptor, suggestedName, controller.signal).then(
            profile => { if (!controller.signal.aborted) setHome(profile); },
            () => { if (!controller.signal.aborted) setHome(null); },
        );
        return () => controller.abort();
    }, [awaitingInput, descriptor, suggestedName]);

    const { presentation } = useReversePairingSession({
        enabled: home != null,
        targetProfileId: home?.id ?? null,
        renewOnExpiry: false,
    });
    React.useEffect(() => {
        if (home === undefined || (home && presentation.phase === 'generating')) return;
        if (home) {
            const profile = presentation.phase === 'succeeded' ? getServerProfileById(presentation.profileId) ?? home : home;
            onProgress({ taskId, home: profile, pending: presentation.phase === 'ready' || presentation.phase === 'adding' });
        }
        if (!awaitingInput || answered.current) return;
        answered.current = true;
        const response = presentation.phase === 'ready' ? { link: presentation.link } : {};
        void runner.respond(taskId, response).catch(() => {
            if (home) onProgress({ taskId, home, pending: false });
        });
    }, [awaitingInput, home, onProgress, presentation, runner, taskId]);
    return null;
}
