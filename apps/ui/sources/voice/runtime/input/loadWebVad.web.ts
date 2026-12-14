import Constants from 'expo-constants';

export async function loadWebVad(): Promise<{
    MicVAD: typeof import('@ricky0123/vad-web').MicVAD;
    assetBaseUrl: string;
}> {
    const directory: unknown = Constants.expoConfig?.extra?.app?.voiceVadAssetDirectory;
    if (typeof directory !== 'string') throw new Error('Web Voice detector assets are unavailable');
    const basePath = String(process.env.EXPO_BASE_URL ?? '').replace(/^\/+|\/+$/gu, '');
    const assetBaseUrl = new URL(`/${basePath ? `${basePath}/` : ''}${directory}/`, globalThis.location.href).href;
    const uri = new URL('voice-vad.mjs', assetBaseUrl).href;
    const { MicVAD } = await import(/* @metro-ignore */ uri);
    return { MicVAD, assetBaseUrl };
}
