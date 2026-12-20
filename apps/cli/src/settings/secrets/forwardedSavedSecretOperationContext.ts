import type { SavedSecretOperationContextV1 } from './savedSecretOperationContext';

const readForwardedOwner = Symbol('readForwardedSavedSecretOperationOwner');

type ForwardedSavedSecretOperationContext = SavedSecretOperationContextV1 & Readonly<{
    [readForwardedOwner]?: () => SavedSecretOperationContextV1 | undefined;
}>;

/** Cached runtime dependencies forward to the active invocation's Account custody. */
export function createForwardedSavedSecretOperationContext(
    readOwner: () => SavedSecretOperationContextV1 | undefined,
): SavedSecretOperationContextV1 {
    return new Proxy({} as SavedSecretOperationContextV1, {
        get(_target, prop) {
            if (prop === readForwardedOwner) return readOwner;
            const owner = readOwner();
            if (!owner) return undefined;
            const value = Reflect.get(owner, prop, owner);
            return typeof value === 'function' ? value.bind(owner) : value;
        },
    });
}

/** An in-flight read must keep the actual invocation owner through settlement. */
export function captureSavedSecretOperationContext(context: SavedSecretOperationContextV1): SavedSecretOperationContextV1 {
    return (context as ForwardedSavedSecretOperationContext)[readForwardedOwner]?.() ?? context;
}
