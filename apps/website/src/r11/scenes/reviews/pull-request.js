// The pull request that two chapters read (shelf.js and the guided tour in data/reviews.js): four stops in reading order, and what
// each file changed.
export const TOUR = [
  { k: 'A', t: 'Start here: what a 409 means', files: ['src/stripe/errors.ts', 'src/stripe/client.ts'],
    say: 'Stripe answers 409 when two confirms race on one payment intent. The client now recognises that as a conflict instead of a generic failure, which the rest of the change builds on.',
    diff: [' export function classify(err: StripeError) {', '+  if (err.statusCode === 409) return \'conflict\';', '   if (err.statusCode >= 500) return \'retryable\';', '   return \'fatal\';', ' }'] },
  { k: 'B', t: 'Retry once, with the same key', files: ['src/stripe/retryPolicy.ts', 'src/stripe/confirmIntent.ts'],
    say: 'This is the heart of the PR. A conflict is retried exactly once with the original idempotency key, and an intent that already succeeded counts as success.',
    diff: [' if (kind === \'conflict\') {', '-  throw err;', '+  const again = await confirm(intent.id, {', '+    idempotencyKey: intent.idempotencyKey,', '+  });', '+  if (again.status === \'succeeded\') return again;', ' }'] },
  { k: 'C', t: 'Checkout stops asking twice', files: ['src/api/checkout.ts'],
    say: 'Checkout used to show an error and let the person press Pay again, which could charge twice. It now waits for the single retry and shows its result.',
    diff: ['-  const res = await confirm(intent.id);', '-  if (res.error) return showError(res.error);', '+  const res = await confirmWithRetry(intent);', '+  if (res.status !== \'succeeded\') return showError(res);'] },
  { k: 'D', t: 'Tests that prove it', files: ['src/stripe/confirmIntent.test.ts', 'src/stripe/retry.test.ts', '.github/workflows/ci.yml'],
    say: 'Two confirms race in a test and exactly one charge lands. CI now runs these tests on Node 22, the version production uses.',
    diff: ['+it(\'charges once when two confirms race\', async () => {', '+  await Promise.all([pay(), pay()]);', '+  expect(charges()).toHaveLength(1);', '+});'] },
];
/** Every changed file with its stop, A to Z, as a file tree lists them. */
export const TOUR_FILES = [...TOUR.flatMap((s) => s.files.map((f) => ({ f, k: s.k }))), { f: 'pnpm-lock.yaml', k: null }].sort((a, b) => a.f.localeCompare(b.f));
export const TOUR_DELTA = { 'src/stripe/errors.ts': '+6 −1', 'src/stripe/client.ts': '+9 −3', 'src/stripe/retryPolicy.ts': '+48 −4', 'src/stripe/confirmIntent.ts': '+31 −12', 'src/api/checkout.ts': '+14 −9', 'src/stripe/confirmIntent.test.ts': '+52', 'src/stripe/retry.test.ts': '+38', '.github/workflows/ci.yml': '+2 −2', 'pnpm-lock.yaml': '+14 −6' };
