import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { resolveHomeCertificateRemedy, type HomeCertificateAvailability, type HomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { randomUUID } from '@/platform/randomUUID';
import { subscribeToHomeCertificatePolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { listServerProfiles, resolveRetainedHomeCertificateAddresses } from '@/sync/domains/server/serverProfiles';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { isManagedHomeClientCertificateLocked, readHomeClientCertificateBinding, resolveHomeClientCertificateControlNative } from '@/sync/runtime/homeClientCertificates/runtime';
import {
    createHomeClientCertificateSelection,
    EMPTY_HOME_CERTIFICATE_SELECTION,
    type HomeCertificateAttempt,
    type HomeClientCertificateSelectionSnapshot,
} from '@/sync/runtime/homeClientCertificates/selection';
import { readHomeClientCertificateFailureCode, type HomeCertificatePasswordInput } from '@/sync/runtime/homeClientCertificates/types';

export { HomeClientCertificatePasswordInput } from '@/sync/runtime/homeClientCertificates/native';
export type { HomeClientCertificateDisplay, HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

const readEmpty = () => EMPTY_HOME_CERTIFICATE_SELECTION;
const subscribeEmpty = () => () => {};
type Selection = ReturnType<typeof createHomeClientCertificateSelection>;

export type HomeClientCertificateControl = HomeClientCertificateSelectionSnapshot & Readonly<{
    origin: string | null;
    availability: HomeCertificateAvailability;
    readOtherUses: (homeId: string) => readonly Readonly<{ label: string; address: string }>[];
    remedy: HomeCertificateRemedy | null;
    locked: boolean;
    choose: () => ReturnType<Selection['choose']>;
    cancel: () => void;
    remove: () => Promise<void>;
    readCertificateAttempt: () => HomeCertificateAttempt | null;
    takeCertificateAttempt: () => HomeCertificateAttempt | null;
    registerImportPasswordInput: (view: HomeCertificatePasswordInput | null) => void;
    submitImportPassword: () => Promise<void>;
}>;

const EMPTY_USES: ReturnType<HomeClientCertificateControl['readOtherUses']> = [];
const SavedHomeCertificateSelections = createContext<Map<string, Selection> | null>(null);
const mountedSavedSelections = new Set<Map<string, Selection>>();

export function forgetSavedHomeCertificateSelection(origin: string): void {
    for (const selections of mountedSavedSelections) {
        const selection = selections.get(origin);
        selections.delete(origin);
        selection?.discard();
    }
}

/** The Homes collection outlives its detail pages while a saved candidate is being checked. */
export function HomeClientCertificateSavedSelectionProvider({ children }: Readonly<{ children: ReactNode }>): ReactElement {
    const selections = useMemo(() => new Map<string, Selection>(), []);
    useEffect(() => {
        mountedSavedSelections.add(selections);
        return () => { mountedSavedSelections.delete(selections); };
    }, [selections]);
    return createElement(SavedHomeCertificateSelections.Provider, { value: selections }, children);
}

export function useHomeClientCertificate(input: Readonly<{
    address: string;
    mode: 'connect' | 'saved';
    targetProfileId?: string;
    enabled: boolean;
    /** A collection row observes its in-progress selection without reading OS key storage. */
    observeBinding?: boolean;
}>): HomeClientCertificateControl {
    const origin = resolveHomeClientCertificateOrigin(input.address);
    const { mode, enabled, targetProfileId, observeBinding = true } = input;
    const native = resolveHomeClientCertificateControlNative();
    const savedSelections = useContext(SavedHomeCertificateSelections);
    const selection = useMemo(() => {
        if (!origin || !native) return null;
        const owner = mode === 'saved' ? savedSelections : null;
        const current = owner?.get(origin);
        if (current) return current;
        const next = createHomeClientCertificateSelection({
            origin, native, mode, nextAttemptId: randomUUID,
            readBinding: readHomeClientCertificateBinding, isLocked: isManagedHomeClientCertificateLocked,
            observePolicy: subscribeToHomeCertificatePolicy,
        });
        owner?.set(origin, next);
        return next;
    }, [origin, mode, native, savedSelections]);

    const passwordInput = useRef<HomeCertificatePasswordInput | null>(null);
    const interaction = useRef<Selection | null>(null);
    const registerImportPasswordInput = useCallback((view: HomeCertificatePasswordInput | null) => {
        passwordInput.current = view;
    }, []);
    const submitImportPassword = useCallback(
        async () => { await selection?.submitImportPassword(passwordInput.current); },
        [selection],
    );

    useEffect(() => {
        if (enabled && observeBinding && selection) return selection.observe();
    }, [enabled, observeBinding, selection]);
    useEffect(() => () => {
        if (interaction.current !== selection) return;
        interaction.current = null;
        const keepSavedVerification = mode === 'saved' && selection?.getSnapshot().phase === 'checking';
        if (!keepSavedVerification) selection?.discard();
    }, [mode, selection]);
    const choose = useCallback(() => {
        if (!selection || !enabled || selection.getSnapshot().phase !== 'idle') return chooseUnavailable();
        interaction.current = selection;
        return selection.choose(async (attempt, signal) => {
            const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
            return await executeSavedHomeCertificateChange({ address: input.address, operation: 'replace', attempt, targetProfileId }, signal);
        });
    }, [selection, enabled, input.address, targetProfileId]);
    const remove = useCallback(async () => {
        if (!selection || !enabled) return;
        await selection.remove(async () => {
            const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
            return await executeSavedHomeCertificateChange({ address: input.address, operation: 'remove', targetProfileId });
        });
    }, [selection, enabled, input.address, targetProfileId]);

    const state = useSyncExternalStore(
        enabled ? selection?.subscribe ?? subscribeEmpty : subscribeEmpty,
        selection?.getSnapshot ?? readEmpty,
        readEmpty,
    );
    const readOtherUses = useCallback((homeId: string) => {
        if (!enabled || !observeBinding || mode !== 'saved' || !origin || !selection?.getSnapshot().binding) {
            return EMPTY_USES;
        }
        return listServerProfiles().flatMap(profile => {
            if (profile.id === homeId) return [];
            const address = resolveRetainedHomeCertificateAddresses(profile).find(candidate =>
                resolveHomeClientCertificateOrigin(candidate) === origin);
            return address ? [{ label: profile.name, address }] : [];
        });
    }, [enabled, observeBinding, mode, origin, selection]);
    const availability = !origin ? 'unavailable' : native ? 'native'
        : Platform.OS === 'web' ? 'browser' : 'unavailable';
    const locked = state.binding?.locked === true || state.policyLocked
        || (origin !== null && isManagedHomeClientCertificateLocked(origin));
    const remedy = useMemo(
        () => resolveHomeCertificateRemedy(
            state.failure && (readHomeClientCertificateFailureCode(state.failure.code) ?? { code: 'client_certificate_unavailable' }),
            availability,
            locked,
        ),
        [state.failure, availability, locked],
    );
    const readCertificateAttempt = useCallback(() => selection?.getSnapshot().certificateAttempt ?? null, [selection]);

    return useMemo(() => ({
        ...state,
        readOtherUses,
        origin,
        availability,
        remedy,
        locked,
        choose,
        cancel: selection?.cancel ?? ignore,
        remove,
        readCertificateAttempt,
        takeCertificateAttempt: selection?.takeCertificateAttempt ?? readNoAttempt,
        registerImportPasswordInput,
        submitImportPassword,
    }), [state, readOtherUses, origin, availability, remedy, locked, choose, selection, remove,
        readCertificateAttempt, registerImportPasswordInput, submitImportPassword]);
}

async function chooseUnavailable(): Promise<'failed'> { return 'failed'; }
function ignore(): void {}
function readNoAttempt(): null { return null; }
