export async function readNativeSecureStoreString(_key: string): Promise<string | null> {
    throw new Error('Native secure store is not available on web runtime');
}

export async function writeNativeSecureStoreString(_key: string, _value: string): Promise<void> {
    throw new Error('Native secure store is not available on web runtime');
}

export async function removeNativeSecureStoreString(_key: string): Promise<void> {
    throw new Error('Native secure store is not available on web runtime');
}
