import Constants from 'expo-constants';

import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';

export async function loadWebVad(): Promise<{
    MicVAD: typeof import('@ricky0123/vad-web').MicVAD;
    assetBaseUrl: string;
}> {
    const directory: unknown = Constants.expoConfig?.extra?.app?.voiceVadAssetDirectory;
    if (typeof directory !== 'string') throw new Error('Web Voice detector assets are unavailable');
    const assetBaseUrl = `${resolveWebDeploymentBaseUrl()}/${directory}/`;
    const uri = new URL('voice-vad.mjs', assetBaseUrl).href;
    const { MicVAD } = await import(/* @metro-ignore */ uri);
    return { MicVAD, assetBaseUrl };
}
