import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { HomeSmallCardsSpecimen, isHomeSmallCardsState } from '@/components/dev/home/HomeSmallCardsSpecimen';
import { HomeHubSpecimen, isHomeCreateFixtureFrame } from '@/components/dev/home/HomeHubSpecimen';
import { isVoiceSetupFixtureFrame } from '@/components/dev/home/voiceSetupFixtures';
import { isHomeAttentionFixtureScene } from '@/components/dev/home/homeAttentionFixtures';

/** Dev-only: the app Home at lab data (lab `hindex` I1; `?machines=1` for I3; `?firstRun=1` for hjourneys J1 with K1; `?voice=SA|SB|SC|SD` for voice-moments Set up voice; `?brief=1` for B1; `?showcase=1` for the first-run default widgets in their empty states; with `&firstRun=1&create=A|J|Jd|Ip|Iu|R|F|S|D` the run above the composer while the draft creates a Vercel sandbox (this device installing, joining, joined; Setup interrupted; a controller running, failed, optional setup failed, ready), owner ruling 2026-12-05; `&provider=<pluginId/localId>` creates another bundled provider's machine; `&agent=<agentId>` draws the first-run composer for another Agent; `?smalls=content|empty|error` for the three Small cards alone in one state). Never reads or writes the Account's Home layout. */
export default function HomeDevScreen() {
    const params = useLocalSearchParams<{ machines?: string; firstRun?: string; voice?: string; brief?: string; showcase?: string; create?: string; provider?: string; agent?: string; smalls?: string; attention?: string }>();
    if (isHomeSmallCardsState(params.smalls)) return <HomeSmallCardsSpecimen state={params.smalls} />;
    return <HomeHubSpecimen machines={params.machines === '1'} firstRun={params.firstRun === '1'} showcase={params.showcase === '1'} voice={isVoiceSetupFixtureFrame(params.voice) ? params.voice : null} brief={params.brief === '1'} create={isHomeCreateFixtureFrame(params.create) ? params.create : null} createProvider={typeof params.provider === 'string' ? params.provider : null} agent={typeof params.agent === 'string' ? params.agent : null} attention={isHomeAttentionFixtureScene(params.attention) ? params.attention : undefined} />;
}
