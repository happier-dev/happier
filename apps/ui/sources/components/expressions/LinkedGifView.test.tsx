import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';

import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { LinkedGifContent } = await import('./LinkedGifView');
const { t } = await import('@/text');

const fixtures: Array<() => void> = [];
afterEach(() => {
  fixtures.splice(0).forEach((cleanup) => cleanup());
  standardCleanup();
});

function setup(options?: Parameters<typeof createGifMediaSourceFixture>[0]) {
  const fixture = createGifMediaSourceFixture(options);
  fixtures.push(fixture.cleanup);
  const expression = {
    kind: 'linked_gif',
    providerId: fixture.sourceId,
    vendorId: 'party-parrot',
    label: 'Party parrot',
    attribution: 'Gifly',
  } as const;
  return { ...fixture, expression };
}

function remoteImages(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return screen.findAll(
    (node) =>
      typeof node.props.uri === 'string' &&
      node.props.uri.startsWith('https://'),
  );
}

describe('LinkedGifView', () => {
  it('reads "GIF unavailable" with its label and acquires nothing when no source resolves', async () => {
    const { context, execute, expression } = setup({ withSource: false });
    const screen = await renderScreen(
      <LinkedGifContent
        expression={expression}
        context={context}
        askBeforeLoadingExternalGifs={false}
      />,
    );
    await flushHookEffects();
    expect(screen.getTextContent()).toContain('Party parrot');
    expect(
      screen.findByTestId('linked-gif')?.props.accessibilityLabel,
    ).toContain('Party parrot');
    expect(execute).not.toHaveBeenCalled();
    expect(remoteImages(screen)).toHaveLength(0);
  });

  it('waits for a tap behind "Ask before loading external GIFs", then acquires once and shows it', async () => {
    const { context, execute, expression } = setup();
    const screen = await renderScreen(
      <LinkedGifContent
        expression={expression}
        context={context}
        askBeforeLoadingExternalGifs
      />,
    );
    await flushHookEffects();
    expect(execute).not.toHaveBeenCalled();
    expect(remoteImages(screen)).toHaveLength(0);

    await screen.pressByTestIdAsync('linked-gif');
    await flushHookEffects();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      qualifiedActionId: 'acme.gifs/acquire',
      input: { itemRef: 'party-parrot' },
    });
    expect(remoteImages(screen).map((node) => node.props.uri)).toContain(
      'https://media.example/party-parrot.gif',
    );
  });

  it('drops a shown GIF at once when its source admission changes, before the owner answers again', async () => {
    const { context, execute, expression } = setup();
    const screen = await renderScreen(
      <LinkedGifContent expression={expression} context={context} askBeforeLoadingExternalGifs={false} />,
    );
    await flushHookEffects();
    expect(remoteImages(screen)).not.toHaveLength(0);

    // The readiness owner hands out a new context (a key or Home change); the next answer is still pending.
    const pending = createDeferred<Awaited<ReturnType<typeof execute>>>();
    execute.mockImplementationOnce(() => pending.promise);
    await screen.update(
      <LinkedGifContent expression={expression} context={{ ...context }} askBeforeLoadingExternalGifs={false} />,
    );
    expect(remoteImages(screen)).toHaveLength(0);
    expect(screen.getTextContent()).toContain('Party parrot');
    await act(async () => {
      pending.resolve({ supported: true, result: { ok: false, error: { code: 'withdrawn', message: 'withdrawn' } } } as never);
      await pending.promise;
    });
    expect(remoteImages(screen)).toHaveLength(0);
  });

  it('acquires once across equal posted references and reacquires when the item changes', async () => {
    const { context, execute, expression } = setup();
    const renderGif = (ref: React.ComponentProps<typeof LinkedGifContent>['expression']) => (
      <LinkedGifContent expression={ref} context={context} askBeforeLoadingExternalGifs={false} />
    );
    const screen = await renderScreen(renderGif(expression));
    await flushHookEffects();
    expect(remoteImages(screen)).not.toHaveLength(0);

    await screen.update(renderGif({ ...expression }));
    await flushHookEffects();
    expect(execute).toHaveBeenCalledTimes(1);

    await screen.update(renderGif({ ...expression, vendorId: 'another-gif' }));
    await flushHookEffects();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]?.[1]).toMatchObject({ input: { itemRef: 'another-gif' } });
  });

  it('falls back to its label as unavailable when the linked image fails to load', async () => {
    const { context, expression } = setup();
    const screen = await renderScreen(
      <LinkedGifContent expression={expression} context={context} askBeforeLoadingExternalGifs={false} />,
    );
    await flushHookEffects();
    const [picture] = remoteImages(screen);
    await act(async () => {
      picture?.props.onError?.('load_failed');
    });
    expect(remoteImages(screen)).toHaveLength(0);
    expect(screen.findByTestId('linked-gif')?.props.accessibilityLabel).toBe(
      `Party parrot, ${t('agentInput.expressions.gifUnavailable')}`,
    );
  });
});
