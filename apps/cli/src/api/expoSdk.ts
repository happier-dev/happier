import { readCommonJsExport } from '@/utils/commonJsExport'

type ExpoSdk = Pick<typeof import('expo-server-sdk'), 'Expo'>

// The Expo SDK (with node-fetch, whatwg-url and tr46) is only needed to send. Every daemon and
// Session host constructs a push client, so the SDK loads with the first send, once per process.
let expoSdk: Promise<ExpoSdk> | undefined
export function loadExpoSdk(): Promise<ExpoSdk> {
    expoSdk ??= import('expo-server-sdk').then(module => readCommonJsExport<ExpoSdk>(module, 'Expo'))
        .catch((error: unknown) => { expoSdk = undefined; throw error })
    return expoSdk
}
