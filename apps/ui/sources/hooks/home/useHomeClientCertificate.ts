import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { resolveHomeCertificateRemedy, type HomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { randomUUID } from '@/platform/randomUUID';
import { resolveHomeConnectionAddress, resolveRetainedHomeAddresses } from '@/sync/domains/server/homeAddressSelection';
import { getServerProfilesGeneration, listServerProfiles, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { homeClientCertificateNative } from '@/sync/runtime/homeClientCertificates/native';
import { isManagedHomeClientCertificateLocked, readHomeClientCertificateBinding, supportsHomeClientCertificateTransport } from '@/sync/runtime/homeClientCertificates/runtime';
import {
    createHomeClientCertificateSelection,
    EMPTY_HOME_CERTIFICATE_SELECTION,
    type HomeCertificateAttempt,
    type HomeClientCertificateSelectionSnapshot,
} from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeCertificatePasswordInput } from '@/sync/runtime/homeClientCertificates/types';

export { HomeClientCertificatePasswordInput } from '@/sync/runtime/homeClientCertificates/native';
export type { HomeClientCertificateDisplay, HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

const readEmpty = () => EMPTY_HOME_CERTIFICATE_SELECTION;
const subscribeEmpty = () => () => {};
type Selection = ReturnType<typeof createHomeClientCertificateSelection>;

export type HomeClientCertificateControl = HomeClientCertificateSelectionSnapshot & Readonly<{
    origin: string | null;
    availability: 'native' | 'browser' | 'unavailable';
    otherUses: readonly Readonly<{ label: string; address: string }>[];
    remedy: HomeCertificateRemedy | null;
    locked: boolean;
    choose: () => ReturnType<Selection['choose']>;
    cancel: () => void;
    remove: () => Promise<void>;
    readCertificateAttempt: () => HomeCertificateAttempt | null;
    registerImportPasswordInput: (view: HomeCertificatePasswordInput | null) => void;
    submitImportPassword: () => Promise<void>;
}>;

const EMPTY_USES: HomeClientCertificateControl['otherUses'] = [];
const readNoUses = () => EMPTY_USES;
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
export function HomeClientCertificateSavedSelectionProvider({ children }: Readonly<{ children: ReactNode }>) {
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
    enabled: boolean;
    /** A collection row observes its in-progress selection without reading OS key storage. */
    observeBinding?: boolean;
}>): HomeClientCertificateControl {
    const origin = resolveHomeClientCertificateOrigin(input.address);
    const { mode, enabled, observeBinding = true } = input;
    const native = supportsHomeClientCertificateTransport ? homeClientCertificateNative : null;
    const savedSelections = useContext(SavedHomeCertificateSelections);
    const selection = useMemo(() => {
        if (!origin || !native) return null;
        const owner = mode === 'saved' ? savedSelections : null;
        const current = owner?.get(origin);
        if (current) return current;
        const next = createHomeClientCertificateSelection({
            origin, native, mode, nextAttemptId: randomUUID,
            readBinding: readHomeClientCertificateBinding, isLocked: isManagedHomeClientCertificateLocked,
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
            return await executeSavedHomeCertificateChange({ address: input.address, operation: 'replace', attempt }, signal);
        });
    }, [selection, enabled, input.address]);
    const remove = useCallback(async () => {
        if (!selection || !enabled) return;
        await selection.remove(async () => {
            const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
            return await executeSavedHomeCertificateChange({ address: input.address, operation: 'remove' });
        });
    }, [selection, enabled, input.address]);

    const state = useSyncExternalStore(
        enabled ? selection?.subscribe ?? subscribeEmpty : subscribeEmpty,
        selection?.getSnapshot ?? readEmpty,
        readEmpty,
    );
    const showUses = enabled && observeBinding && mode === 'saved' && Boolean(state.binding) && Boolean(origin);
    const currentAddress = canonicalizeServerUrl(input.address);
    const readOtherUses = useMemo(() => {
        if (!showUses) return readNoUses;
        let lastGeneration = -1;
        let otherUses = EMPTY_USES;
        return () => {
            const generation = getServerProfilesGeneration();
            if (generation === lastGeneration) return otherUses;
            lastGeneration = generation;
            const next = listServerProfiles().flatMap(profile => {
                if (canonicalizeServerUrl(resolveHomeConnectionAddress(profile)) === currentAddress) return [];
                const address = resolveRetainedHomeAddresses(profile).find(candidate =>
                    resolveHomeClientCertificateOrigin(candidate) === origin);
                return address ? [{ label: profile.name, address }] : [];
            });
            if (next.length !== otherUses.length || next.some((row, index) => {
                return row.label !== otherUses[index]?.label || row.address !== otherUses[index]?.address;
            })) otherUses = next;
            return otherUses;
        };
    }, [currentAddress, origin, showUses]);
    const otherUses = useSyncExternalStore(showUses ? subscribeServerProfiles : subscribeEmpty, readOtherUses, readNoUses);
    const availability = !origin ? 'unavailable' : native ? 'native' : Platform.OS === 'web' ? 'browser' : 'unavailable';
    const locked = state.binding?.locked === true || (origin !== null && isManagedHomeClientCertificateLocked(origin));
    const remedy = useMemo(
        () => resolveHomeCertificateRemedy(state.failure, availability, locked),
        [state.failure, availability, locked],
    );
    const readCertificateAttempt = useCallback(() => selection?.getSnapshot().certificateAttempt ?? null, [selection]);

    return useMemo(() => ({
        ...state,
        otherUses,
        origin,
        availability,
        remedy,
        locked,
        choose,
        cancel: selection?.cancel ?? ignore,
        remove,
        readCertificateAttempt,
        registerImportPasswordInput,
        submitImportPassword,
    }), [state, otherUses, origin, availability, remedy, locked, choose, selection, remove,
        readCertificateAttempt, registerImportPasswordInput, submitImportPassword]);
}

async function chooseUnavailable(): Promise<'failed'> { return 'failed'; }
function ignore(): void {}
