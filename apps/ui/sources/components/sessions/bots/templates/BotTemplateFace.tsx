import * as React from 'react';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

import { PortablePetFace } from '@/components/sessions/bots/face/PortablePetFace';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';

/** What a template's face is drawn from: the seed saved with it, as its copy draws it, or the name until one is chosen. */
export const botTemplateFaceSeed = (identity: BotTemplateContentV1['identity']) => identity.face?.seed ?? identity.name;

/**
 * A template's face wherever the template itself is shown (header, What you get): the pet that travels with it when it
 * has one, otherwise its seeded face. Still, as every template identity is, until it is asked something.
 */
export function BotTemplateFace(props: Readonly<{
    identity: BotTemplateContentV1['identity'];
    pet?: BotTemplateContentV1['pet'];
    size: number;
    working?: boolean;
}>) {
    const face = props.identity.face ?? null;
    const seed = botTemplateFaceSeed(props.identity);
    return props.pet
        ? <PortablePetFace pet={props.pet} seed={seed} face={face} size={props.size} motion={false} />
        : <SessionBotFace facts={{ seed, face }} size={props.size} mood={props.working ? 'working' : undefined} motion={props.working ? undefined : false} />;
}
