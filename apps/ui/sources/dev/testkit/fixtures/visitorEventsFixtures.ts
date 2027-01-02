import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import type { DeploymentEventView } from '@/components/projects/deployments/versions/useDeploymentEvents';

import { VISITOR_VERSIONS_NOW } from './visitorVersionsFixtures';

/** A long address, as shops have them. */
const LETTERS = 'https://little-kiln.example/letters-from-the-workshop/spring-and-summer/sign-up';

export function createVisitorEvents(): readonly DeploymentEventView[] {
    const event = (name: string, meaning: string | null, more: Partial<DeploymentEventView> = {}): DeploymentEventView => ({ name, meaning, source: 'code', days: [48, 53, 54, 57, 57, 61, 40], total: 370, lastArrivedAtMs: VISITOR_VERSIONS_NOW - 240_000,
        waitsForFirst: false, missing: null, place: null, uses: [], ...more });
    const funnel = { kind: 'funnel', id: 'order', title: 'From the shop to the order' } as const;
    return [
        event('ask_pressed', 'Somebody presses “Ask about this piece”', { source: 'page', days: [0, 0, 0, 0, 0, 0, 0], total: 0, lastArrivedAtMs: null, waitsForFirst: true, place: { address: 'https://little-kiln.example/shop/teapot', key: 'teapot-events' } }),
        event('newsletter_signed_up', 'Somebody signs up for the newsletter', { source: 'page', place: { address: LETTERS, key: 'newsletter-events' }, missing: { address: LETTERS, sinceMs: VISITOR_VERSIONS_NOW - 93_600_000, arrivedSince: true }, uses: [{ kind: 'test', id: 'sign-up', title: 'Which sign-up page gets more readers?' }, { kind: 'check', id: 'below-4', title: 'Below 4 of 100', href: buildNumberCheckHref({ automationId: 'below-4', triggerId: 'schedule' }) }] }),
        event('basket_added', 'Somebody puts a piece in the basket', { source: 'page', place: { address: 'https://little-kiln.example/shop/teapot', key: 'teapot-events' }, uses: [funnel], missing: { address: 'https://little-kiln.example/shop/teapot', sinceMs: VISITOR_VERSIONS_NOW - 7_200_000, arrivedSince: false } }),
        event('order_placed', 'Somebody orders', { total: 1_850, days: [24, 27, 28, 28, 27, 31, 20], uses: [funnel, ...['Free shipping from?', 'Which first line?', 'Which product page fills more baskets?', 'Presents: a set, or one by one?'].map((title, index) => ({ kind: 'test' as const, id: `test-${index}`, title }))] }),
        event('$pageview', null, { source: 'builtIn', total: 310_480, days: [4100, 4500, 4600, 4700, 4650, 5000, 3930], uses: [{ kind: 'product', id: 'product', title: 'Product' }] }),
        event('present_opened', 'Somebody opens a present', { days: [0, 0, 0, 0, 0, 0, 0], total: 0, lastArrivedAtMs: VISITOR_VERSIONS_NOW - 40 * 86_400_000 }),
    ];
}
