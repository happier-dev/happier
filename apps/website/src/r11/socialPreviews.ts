import { FEATURE_GROUPS } from './navigation';

/**
 * The pictures a chat or a social site shows for a link: one per feature group and one for the use cases. Each is a
 * landed scene of this site under the group's own name, drawn by `scripts/generate-social-assets.mjs --previews=<site>`.
 */
export const SOCIAL_PREVIEWS = {
    build: { ogImage: '/og/build.jpg', ogImageAlt: 'Build with agents: a row of pixel Bots, each busy with its own job.' },
    together: { ogImage: '/og/together.jpg', ogImageAlt: 'Work together: people and agents sitting side by side on the benches of a sauna.' },
    hands: { ogImage: '/og/hands.jpg', ogImageAlt: 'Hands on: a phone in a jeans pocket asks whether an agent may go on, with the buttons Deny and Allow once.' },
    anywhere: { ogImage: '/og/anywhere.jpg', ogImageAlt: 'Run anywhere: agents at work on a laptop, a server, a cloud sandbox and a team server.' },
    ship: { ogImage: '/og/ship.jpg', ogImageAlt: 'Ship and operate: a lighthouse shines on the one service that needs you, and an agent has the reason.' },
    'use-cases': { ogImage: '/og/use-cases.jpg', ogImageAlt: 'What people do with Happier: a machine takes an issue through plan, build, test and review, up to the Merge button.' },
} as const satisfies Record<string, { ogImage: `/og/${string}.jpg`; ogImageAlt: string }>;

/** A feature page shows its group's picture. The Software Factory stands outside the groups, and is built with agents. */
export function featurePreview(path: string) {
    const group = FEATURE_GROUPS.find(({ items }) => items.some(({ href }) => href === path));
    const id = group?.id ?? 'build';
    return id in SOCIAL_PREVIEWS ? SOCIAL_PREVIEWS[id as keyof typeof SOCIAL_PREVIEWS] : SOCIAL_PREVIEWS.build;
}
