import * as React from 'react';
import { Platform } from 'react-native';
import { TokenStorage } from '@/auth/storage/tokenStorage';

import { selectClientHome, setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { selectAllHomes } from '@/sync/domains/server/selection/homeViewSelectionState';
import { resolveServerProfileScopeId, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { useUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { offerThisComputerConnectionToHome } from '@/components/serverProfiles/offerThisComputerConnectionToHome';

import {
    resolveAddHomePaths,
    shouldFocusConnectedHome,
    transitionAddHomePane,
    type AddHomeAvailabilityInput,
    type AddHomePane,
    type AddHomePath,
} from './addHomeFlowModel';

export type AddHomeConnectedResult = Readonly<{
    kind: 'focused' | 'connected';
    profile: ServerProfile;
}>;

/** One path, handover, and post-sign-in focus decision for every Add a Home presentation. */
export function useAddHomeFlow(input: AddHomeAvailabilityInput & Readonly<{
    initialPath?: AddHomePath;
    initialAddress?: string;
    onReturnToOpener?: () => void;
}>) {
    const [pane, setPane] = React.useState<AddHomePane>(() => {
        // Only preselect a verified service. Otherwise start with the existing empty picker;
        // an explicit path remains the person's choice, including an unsupported service.
        const initialPath = input.initialPath ?? (input.serviceStatus === 'ready' ? 'service' : 'other_service');
        return initialPath === 'direct' || initialPath === 'other_service'
            ? { pane: initialPath, initialAddress: input.initialAddress }
            : { pane: initialPath };
    });
    const [completion, setCompletion] = React.useState<AddHomeConnectedResult | null>(null);
    const paths = React.useMemo(() => resolveAddHomePaths(input), [
        input.serviceStatus,
        input.serviceHostsHome,
        input.canSetUpServerHome,
    ]);
    // Capture the answer at entry. An unknown projection must not become an accidental first-Home
    // decision after authentication adds a credential and updates that projection.
    const usableHomesAtEntry = React.useRef(useUsableHomeServerIds()).current;
    const shouldFocusNewHome = shouldFocusConnectedHome(usableHomesAtEntry);

    const choosePath = React.useCallback((path: AddHomePath) => {
        setCompletion(null);
        setPane((current) => transitionAddHomePane(current, { kind: 'choose_path', path }));
    }, []);
    const connectAsHome = React.useCallback((address: string) => {
        setCompletion(null);
        setPane((current) => transitionAddHomePane(current, { kind: 'connect_as_home', address }));
    }, []);
    const back = React.useCallback(() => {
        setCompletion(null);
        setPane((current) => transitionAddHomePane(current, { kind: 'back' }));
    }, []);
    const { onReturnToOpener } = input;
    const onConnected = React.useCallback(async (profile: ServerProfile): Promise<AddHomeConnectedResult | undefined> => {
        if (onReturnToOpener) {
            onReturnToOpener();
            return;
        }
        // Only a Home that is new here asks. Any other time, this computer connects from its settings page.
        if (!usableHomesAtEntry?.includes(resolveServerProfileScopeId(profile))) await offerThisComputerConnectionToHome(profile);
        // Reconnecting a Home already usable at entry is a return to that Home.
        // A newly added Home still preserves the person's existing focus.
        if (shouldFocusConnectedHome(usableHomesAtEntry, resolveServerProfileScopeId(profile))) {
            try {
                const switched = await setActiveServerAndSwitch({
                    serverId: profile.id,
                    scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                });
                if (switched !== 'blocked') {
                    const result = { kind: 'focused', profile } as const;
                    setCompletion(result);
                    return result;
                }
            } catch {
                // The Home was saved and authenticated; keep the explicit Open action available.
            }
        }
        const result = { kind: 'connected', profile } as const;
        setCompletion(result);
        return result;
    }, [onReturnToOpener, usableHomesAtEntry]);
    const homeConnected = React.useCallback(async (profile: ServerProfile, address?: string) => {
        setCompletion(null);
        const credentials = await TokenStorage.getCredentialsForServerUrl(
            profile.canonicalServerUrl ?? profile.serverUrl,
            { serverId: resolveServerProfileScopeId(profile) },
        );
        if (credentials) {
            await onConnected(profile);
            return;
        }
        setPane((current) => transitionAddHomePane(current, { kind: 'home_connected', profile, address }));
    }, [onConnected]);
    const openConnectedHome = React.useCallback(async (profile: ServerProfile) => await selectClientHome({
        serverId: profile.id,
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
    }), []);
    const showAllHomes = React.useCallback(async () => {
        await selectAllHomes({ scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()) });
    }, []);

    return { pane, paths, completion, shouldFocusNewHome, choosePath, connectAsHome, homeConnected, back, onConnected, openConnectedHome, showAllHomes };
}
