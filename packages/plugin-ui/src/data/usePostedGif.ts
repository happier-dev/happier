import { useCallback, useEffect, useMemo, useState } from 'react';

export type PostedGifResolution =
    | Readonly<{ kind: 'unavailable' | 'consent_required'; label: string }>
    | Readonly<{ kind: 'linked'; label: string; attribution: string; url: string }>;

type PostedGifState = PostedGifResolution | Readonly<{ kind: 'resolving'; label: string }>;

/** The native and hosted presenters borrow the same consent and URL lifecycle. */
export function usePostedGif({
    providerId,
    vendorId,
    label,
    consentScope,
    availability,
    resolve,
}: Readonly<{
    providerId: string;
    vendorId: string;
    label: string;
    consentScope: unknown;
    availability: unknown;
    resolve(consent: boolean, signal: AbortSignal): Promise<PostedGifResolution>;
}>) {
    const consentIdentity = useMemo(() => ({}), [consentScope, providerId, vendorId]);
    const [allowed, setAllowed] = useState<typeof consentIdentity | null>(null);
    const consent = allowed === consentIdentity;
    const inputs = useMemo(
        () => ({ availability, consent, label, resolve }),
        [availability, consent, label, resolve],
    );
    const [settled, setSettled] = useState<Readonly<{
        inputs: typeof inputs;
        resolution: PostedGifResolution;
    }> | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const settle = (resolution: PostedGifResolution) => {
            if (!controller.signal.aborted) setSettled({ inputs, resolution });
        };
        void inputs.resolve(inputs.consent, controller.signal).then(
            settle, () => settle({ kind: 'unavailable', label: inputs.label }),
        );
        return () => controller.abort();
    }, [inputs]);

    // An old URL is withheld during re-admission, before the next effect or response can run.
    const state: PostedGifState = settled && (
        settled.inputs === inputs ||
        (settled.resolution.kind === 'unavailable' && settled.resolution.label === label)
    ) ? settled.resolution : { kind: 'resolving', label };
    const grantConsent = useCallback(() => setAllowed(consentIdentity), [consentIdentity]);
    const onImageError = useCallback(() => {
        setSettled(current =>
            current?.inputs === inputs && current.resolution.kind === 'linked'
                ? { inputs, resolution: { kind: 'unavailable', label: current.resolution.label } }
                : current,
        );
    }, [inputs]);

    return { state, grantConsent, onImageError };
}
