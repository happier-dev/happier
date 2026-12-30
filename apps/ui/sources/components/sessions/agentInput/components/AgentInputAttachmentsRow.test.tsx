import * as React from 'react';
import { act } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ComposerAttachmentViewV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type {
  PluginProjectedComposerAttachmentEntryV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

import type { AgentInputAttachmentsRowItem } from '../agentInputContracts';
import { HappierUiPlatformProvider, HAPPIER_ANDROID_MINIMUM_INTERACTIVE_TARGET_SIZE, HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { layoutHitArea, readHitArea } from '@/dev/testkit/harness/hitFrameReach';
import type { FocusReturnRef } from '@/keyboard/focusReturn';

const attachmentRowPlatform = vi.hoisted(() => ({
  os: 'web' as 'android' | 'web',
}));
const attachmentRowFocus = vi.hoisted(() => ({
  focusedTestIDs: [] as string[],
}));

type AttachmentRowPressableMockProps = React.Attributes &
  Readonly<{
    children?: React.ReactNode;
    testID?: string;
  }>;

installAgentInputCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      Pressable: React.forwardRef<any, AttachmentRowPressableMockProps>(
        ({ children, ...props }, ref) => {
          React.useImperativeHandle(
            ref,
            () => ({
              focus: () => {
                if (typeof props.testID === 'string') {
                  attachmentRowFocus.focusedTestIDs.push(props.testID);
                }
              },
            }),
            [props.testID],
          );
          return React.createElement('Pressable', props, children);
        },
      ),
      Platform: {
        get OS() {
          return attachmentRowPlatform.os;
        },
        select: (value: Record<string, unknown>) =>
          value[attachmentRowPlatform.os] ??
          value.native ??
          value.web ??
          value.default ??
          null,
      },
    });
  },
  modal: async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
      spies: {
        show: vi.fn(),
        alert: vi.fn(),
        confirm: vi.fn(),
        prompt: vi.fn(),
      },
    }).module;
  },
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
      translate: (key) => (key === 'common.remove' ? 'Remove' : key),
    });
  },
});

vi.mock('expo-image', () => ({
  Image: (props: Record<string, unknown>) =>
    React.createElement('Image', props, null),
}));

vi.mock('@/components/ui/theme/haptics', () => ({ hapticsLight: vi.fn() }));

// Configure the native SDK boundary before renderer consumers import it, and
// collect the component graph before entering any timed mounted interaction.
const { View } = await import('react-native');
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { AgentInputAttachmentsRow } = await import('./AgentInputAttachmentsRow');
const { restoreFocusToBestTarget } = await import('@/keyboard/focusReturn');
const { Modal } = await import('@/modal');

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style)) {
    return style.reduce<Record<string, unknown>>(
      (result, entry) => ({ ...result, ...flattenStyle(entry) }),
      {},
    );
  }
  return typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

function findNearestHostParent(
  node: ReactTestInstance | undefined,
): ReactTestInstance | null {
  let parent = node?.parent ?? null;
  while (parent && typeof parent.type !== 'string') {
    parent = parent.parent;
  }
  return parent;
}

describe('AgentInputAttachmentsRow', () => {
  beforeEach(() => {
    attachmentRowPlatform.os = 'web';
    attachmentRowFocus.focusedTestIDs.length = 0;
  });

  it('keeps Android removal reachable through invisible, neighbour-bounded hit areas', async () => {
    attachmentRowPlatform.os = 'android';
    const screen = await renderScreen(
      <HappierUiPlatformProvider platform={{ platform: 'android', colorScheme: 'light' }}><AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'badge',
              key: 'issue',
              label: 'Issue 42',
              testID: 'android-badge',
              onPress: () => {},
              onRemove: () => {},
            },
            {
              kind: 'media',
              key: 'screenshot',
              label: 'Screenshot',
              media: 'image',
              preview: {
                kind: 'image',
                uri: 'https://example.test/screenshot.png',
              },
              onRemove: () => {},
            },
            {
              kind: 'surface',
              key: 'summary',
              label: 'Incident summary',
              sizing: 'content',
              renderedContent: <View />,
              testID: 'android-surface',
              onPress: () => {},
              onRemove: () => {},
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      /></HappierUiPlatformProvider>,
    );
    const pairs = [
      ['android-badge-preview', 'android-badge-remove'],
      [
        'agent-input-attachment-image:screenshot',
        'agent-input-attachment-remove:screenshot',
      ],
      ['android-surface-preview', 'android-surface-remove'],
    ] as const;

    for (const [previewTestID, removeTestID] of pairs) {
      const preview = screen
        .findAllByTestId(previewTestID)
        .find((node) => typeof node.type === 'string');
      const remove = screen
        .findAllByTestId(removeTestID)
        .find((node) => typeof node.type === 'string');
      expect(findNearestHostParent(preview)).toBe(
        findNearestHostParent(remove),
      );
      const picture = removeTestID === 'agent-input-attachment-remove:screenshot';
      // A chip's icon-only control measures 16; the picture's corner disc and a cut-out's mark declare 20.
      const drawn = removeTestID === 'android-badge-remove' ? { width: 16, height: 16 } : readHitArea(remove!).drawn;
      const area = await layoutHitArea(() => screen.findHostByTestId(removeTestID), drawn);
      expect(area.width).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      expect(area.height).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      if (!picture) expect(area.height).toBe(HAPPIER_ANDROID_MINIMUM_INTERACTIVE_TARGET_SIZE);
      // The compact ink stays compact; 48 is a hit policy, never a drawn minimum.
      expect(area.drawn).toEqual(drawn);
      expect(screen.findHostByTestId(removeTestID)?.props.accessibilityRole).toBe('button');
    }
  });

  it('lets a finger reach a content surface header control past the card edge (the card body clips, not the header)', async () => {
    const { hitAreaClippingAncestors } = await import('@/dev/testkit/harness/hitFrameReach');
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[{
          kind: 'surface', key: 'summary', label: 'Incident summary', sizing: 'content',
          renderedContent: <View />, testID: 'clip-surface', onPress: () => {}, onRemove: () => {},
        }] satisfies readonly AgentInputAttachmentsRowItem[]}
      />,
    );
    const card = screen.findAllByTestId('clip-surface').find((node) => typeof node.type === 'string')!;
    for (const testID of ['clip-surface-preview', 'clip-surface-remove']) {
      const control = screen.findAllByTestId(testID).find((node) => typeof node.type === 'string')!;
      expect(hitAreaClippingAncestors(control, card.parent ?? undefined).map((node) => String(node.props.testID ?? node.type))).toEqual([]);
    }
  });

  it('numbers the tray pictures in tray order on their corner and leaves other items unnumbered', async () => {
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'media',
              key: 'before',
              attachmentId: 'draft-a',
              label: 'before.png',
              media: 'image',
              preview: {
                kind: 'image',
                uri: 'https://example.test/before.png',
              },
              onRemove: () => {},
            },
            {
              kind: 'badge',
              key: 'trace',
              attachmentId: 'draft-t',
              label: 'trace.json',
              onRemove: () => {},
            },
            {
              kind: 'media',
              key: 'after',
              attachmentId: 'draft-b',
              label: 'after.png',
              media: 'image',
              renderedPreview: <View />,
              onRemove: () => {},
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      />,
    );

    const number = (key: string) =>
      screen
        .findAllByTestId(`agent-input-attachment-number:${key}`)
        .find((node) => typeof node.type === 'string');
    const textOf = (node: ReactTestInstance | undefined): string =>
      !node
        ? ''
        : node.children
            .map((child) => (typeof child === 'string' ? child : textOf(child)))
            .join('');
    expect(textOf(number('before'))).toBe('1');
    expect(textOf(number('after'))).toBe('2');
    expect(number('trace')).toBeUndefined();
  });

  it('puts a transparent picture on the transparency board the Media stage uses, and an opaque one on its plain tile', async () => {
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'media',
              key: 'logo',
              label: 'logo.png',
              media: 'image',
              preview: { kind: 'image', uri: 'https://example.test/logo.png', mimeType: 'image/png' },
            },
            {
              kind: 'media',
              key: 'staged',
              label: 'icon.webp',
              media: 'image',
              renderedPreview: <View />,
              onPress: () => {},
            },
            {
              kind: 'media',
              key: 'photo',
              label: 'photo.jpg',
              media: 'image',
              preview: { kind: 'image', uri: 'https://example.test/photo.jpg', mimeType: 'image/jpeg' },
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      />,
    );
    const board = (key: string) => screen.findAllByTestId(`agent-input-attachment-checkerboard:${key}`);
    expect(board('logo').length).toBeGreaterThan(0);
    expect(board('staged').length).toBeGreaterThan(0);
    expect(board('photo')).toHaveLength(0);
  });

  it('renders a host-projected staged-media thumbnail without requiring a direct image URI', async () => {
    const onPreview = vi.fn();

    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'media',
              key: 'composer-video',
              label: 'Incident recording',
              media: 'video',
              renderedPreview: <View testID="host-staged-thumbnail" />,
              onPress: onPreview,
              onRemove: () => {},
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      />,
    );

    expect(screen.findByTestId('host-staged-thumbnail')).toBeDefined();
    await screen.pressByTestIdAsync(
      'agent-input-attachment-media:composer-video',
    );
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it('moves focus to the surviving Remove button and then the Composer after host removal', async () => {
    const focusComposer = vi.fn();

    function Harness(): React.ReactElement {
      const [items, setItems] = React.useState<
        readonly AgentInputAttachmentsRowItem[]
      >([
        {
          kind: 'badge',
          key: 'first',
          label: 'First attachment',
          testID: 'focus-first',
          onPress: () => {},
          onRemove: () => {
            setItems((current) =>
              current.filter((item) => item.key !== 'first'),
            );
          },
        },
        {
          kind: 'badge',
          key: 'second',
          label: 'Second attachment',
          testID: 'focus-second',
          onPress: () => {},
          onRemove: () => {
            setItems((current) =>
              current.filter((item) => item.key !== 'second'),
            );
          },
        },
      ]);
      return (
        <AgentInputAttachmentsRow
          items={items}
          onRequestComposerFocus={focusComposer}
        />
      );
    }

    const screen = await renderScreen(<Harness />);

    await screen.pressByTestIdAsync('focus-first-remove');
    expect(attachmentRowFocus.focusedTestIDs).toEqual(['focus-second-remove']);
    expect(focusComposer).not.toHaveBeenCalled();

    await screen.pressByTestIdAsync('focus-second-remove');
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });

  it('gives each plugin attachment removal a distinct localized name without opening its preview', async () => {
    const { projectComposerAttachmentRowItems } =
      await import('../../composer/composerAttachmentProjection');
    const onRemove = vi.fn();
    const onPreview = vi.fn();
    const attachments = [
      {
        v: 1,
        instanceId: 'issue-42',
        attachment: { pluginId: 'acme.issues', localId: 'issue' },
        key: '42',
        value: { issueId: 42 },
        presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        availability: { status: 'ready' },
      },
      {
        v: 1,
        instanceId: 'issue-43',
        attachment: { pluginId: 'acme.issues', localId: 'issue' },
        key: '43',
        value: { issueId: 43 },
        presentation: { label: 'Issue #43', typeLabel: 'Issue' },
        availability: { status: 'ready' },
      },
    ] satisfies readonly ComposerAttachmentViewV1[];
    const entry = {
      id: 'acme.issues/issue',
      pluginId: 'acme.issues',
      identity: { pluginId: 'acme.issues', localId: 'issue' },
      occurrenceId: 'issues-generation-7',
      definition: {
        id: 'issue',
        title: 'Issue',
        icon: 'file',
        cardinality: 'many' as const,
        valueSchema: { type: 'object' },
        preview: {
          kind: 'surface' as const,
          renderer: { renderer: 'issue-preview' },
          presentation: 'popover' as const,
        },
      },
    } satisfies PluginProjectedComposerAttachmentEntryV1;
    const items = projectComposerAttachmentRowItems({
      attachments,
      onRemove,
      entriesById: { [entry.id]: entry },
      resolveInteraction: () => ({ onPress: onPreview }),
    });
    const screen = await renderScreen(
      <AgentInputAttachmentsRow items={items} />,
    );
    const removeLabels = ['Remove: Issue: Issue #42', 'Remove: Issue: Issue #43'];
    const removals = screen.tree.root.findAll(
      (node: any) =>
        typeof node.type === 'string' &&
        node.props.role === 'button' &&
        removeLabels.includes(node.props.accessibilityLabel),
    );

    expect(removals).toHaveLength(2);
    for (const remove of removals) {
      const area = await layoutHitArea(() => remove, { width: 16, height: 16 });
      expect(area.width).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      expect(area.height).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      act(() => {
        remove.props.onPress?.({} as never);
      });
    }

    expect(onRemove).toHaveBeenCalledTimes(2);
    expect(onRemove).toHaveBeenCalledWith('issue-42');
    expect(onRemove).toHaveBeenCalledWith('issue-43');
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('returns from the image stage to the picture that opened it', async () => {
    const screen = await renderScreen(
      <AgentInputAttachmentsRow items={['first', 'second'].map((key) => ({
        kind: 'media', key, label: `${key}.png`, media: 'image',
        preview: { kind: 'image', uri: `https://example.test/${key}.png` },
      }))} />,
    );

    await screen.pressByTestIdAsync('agent-input-attachment-image:second');
    const modal = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    expect(modal?.props).toMatchObject({ initialIndex: 1 });
    expect(restoreFocusToBestTarget(modal?.focusReturnRef)).toBe(true);
    expect(attachmentRowFocus.focusedTestIDs).toEqual(['agent-input-attachment-image:second']);
  });

  it('keeps compact badge/media/surface items in one rail and puts a content surface in the row-owned band', async () => {
    const onRemove = vi.fn();
    const items = [
      {
        kind: 'badge',
        key: 'browser',
        label: 'Browser context',
        testID: 'row-badge',
      },
      {
        kind: 'media',
        key: 'image',
        label: 'Screenshot',
        media: 'image',
        preview: { kind: 'image', uri: 'https://example.test/screenshot.png' },
        testID: 'row-media',
      },
      {
        kind: 'surface',
        key: 'compact',
        label: 'Compact attachment',
        sizing: 'compact',
        renderedContent: <View testID="row-surface-compact" />,
        testID: 'row-surface-compact-host',
      },
      {
        kind: 'surface',
        key: 'content',
        label: 'Content attachment',
        sizing: 'content',
        renderedContent: <View testID="row-surface-content" />,
        testID: 'row-surface-content-host',
        onRemove,
      },
    ] satisfies readonly AgentInputAttachmentsRowItem[];

    const screen = await renderScreen(
      <AgentInputAttachmentsRow items={items} />,
    );
    const horizontalRails = screen.tree.root.findAll(
      (node: any) =>
        node.type === 'ScrollView' && node.props.horizontal === true,
    );

    expect(horizontalRails).toHaveLength(1);
    expect(
      horizontalRails[0]?.findByProps({ testID: 'row-badge' }),
    ).toBeTruthy();
    expect(
      horizontalRails[0]?.findByProps({
        testID: 'agent-input-attachment-image:image',
      }),
    ).toBeTruthy();
    expect(
      horizontalRails[0]?.findByProps({ testID: 'row-surface-compact' }),
    ).toBeTruthy();
    expect(() =>
      horizontalRails[0]?.findByProps({ testID: 'row-surface-content' }),
    ).toThrow();
    expect(screen.findByTestId('row-surface-content')).toBeTruthy();
    expect(screen.findByTestId('row-surface-content-host-remove')).toBeTruthy();
  });

  it('mounts only visible content surface bodies while every host header remains reachable in the bounded attachment viewport', async () => {
    const items = Array.from({ length: 64 }, (_value, index) => ({
      kind: 'surface' as const,
      key: `native-content-${index}`,
      label: `Native content attachment ${index}`,
      sizing: 'content' as const,
      renderedContent: <View testID={`native-content-body:${index}`} />,
      testID: `native-content-surface:${index}`,
    })) satisfies readonly AgentInputAttachmentsRowItem[];
    const render = (offset: number) =>
      React.createElement(AgentInputAttachmentsRow, {
        items,
        verticalViewport: { offset, height: 48 },
      });

    const screen = await renderScreen(render(0));

    expect(screen.findHostByTestId('native-content-surface:0')).toBeTruthy();
    expect(screen.findHostByTestId('native-content-surface:63')).toBeTruthy();
    expect(screen.findAllByTestId('native-content-body:0')).toHaveLength(0);
    expect(screen.findAllByTestId('native-content-body:63')).toHaveLength(0);

    const contentBand = screen.findByTestId(
      'agent-input-attachment-content-surface-band',
    );
    const firstSurface = screen.findHostByTestId('native-content-surface:0');
    const lastSurface = screen.findHostByTestId('native-content-surface:63');
    expect(contentBand).toBeTruthy();
    expect(firstSurface).toBeTruthy();
    expect(lastSurface).toBeTruthy();

    act(() => {
      contentBand?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 64 * 48 } },
      });
      firstSurface?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 48 } },
      });
      lastSurface?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 63 * 48, width: 320, height: 48 } },
      });
    });

    expect(screen.findAllByTestId('native-content-body:0')).toHaveLength(1);
    expect(screen.findAllByTestId('native-content-body:63')).toHaveLength(0);

    await act(async () => {
      await screen.update(render(63 * 48));
    });

    expect(screen.findAllByTestId('native-content-body:0')).toHaveLength(0);
    expect(screen.findAllByTestId('native-content-body:63')).toHaveLength(1);
  });

  it('requires the compact rail viewport as well as the attachment viewport before mounting compact surface bodies', async () => {
    const items = [
      {
        kind: 'surface',
        key: 'compact-first',
        label: 'First compact surface',
        sizing: 'compact',
        renderedContent: <View testID="native-compact-body:first" />,
        testID: 'native-compact-surface:first',
      },
      {
        kind: 'surface',
        key: 'compact-second',
        label: 'Second compact surface',
        sizing: 'compact',
        renderedContent: <View testID="native-compact-body:second" />,
        testID: 'native-compact-surface:second',
      },
    ] satisfies readonly AgentInputAttachmentsRowItem[];
    const element = React.createElement(AgentInputAttachmentsRow, {
      items,
      verticalViewport: { offset: 0, height: 48 },
    });
    const screen = await renderScreen(element);

    expect(screen.findAllByTestId('native-compact-body:first')).toHaveLength(0);
    expect(screen.findAllByTestId('native-compact-body:second')).toHaveLength(
      0,
    );

    const compactViewport = screen.findByTestId(
      'agent-input-attachment-compact-viewport',
    );
    const firstSurface = screen.findByTestId('native-compact-surface:first');
    const secondSurface = screen.findByTestId('native-compact-surface:second');
    expect(compactViewport).toBeTruthy();
    expect(firstSurface).toBeTruthy();
    expect(secondSurface).toBeTruthy();

    act(() => {
      compactViewport?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 64, height: 48 } },
      });
      firstSurface?.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 64, height: 48 } },
      });
      secondSurface?.props.onLayout?.({
        nativeEvent: { layout: { x: 80, y: 0, width: 64, height: 48 } },
      });
    });

    expect(screen.findAllByTestId('native-compact-body:first')).toHaveLength(1);
    expect(screen.findAllByTestId('native-compact-body:second')).toHaveLength(
      0,
    );

    act(() => {
      compactViewport?.props.onScroll?.({
        nativeEvent: { contentOffset: { x: 80, y: 0 } },
      });
    });

    expect(screen.findAllByTestId('native-compact-body:first')).toHaveLength(0);
    expect(screen.findAllByTestId('native-compact-body:second')).toHaveLength(
      1,
    );
  });

  it('keeps host-owned removal labelled, reachable, and minimum-sized for every row arm', async () => {
    const removeBadge = vi.fn();
    const removeMedia = vi.fn();
    const removeSurface = vi.fn();
    const items = [
      {
        kind: 'badge',
        key: 'issue',
        label: 'Issue 42',
        testID: 'row-remove-badge',
        removeAccessibilityLabel: 'Remove issue 42',
        onRemove: removeBadge,
      },
      {
        kind: 'media',
        key: 'screenshot',
        label: 'Screenshot',
        media: 'image',
        preview: { kind: 'image', uri: 'https://example.test/screenshot.png' },
        removeAccessibilityLabel: 'Remove screenshot',
        onRemove: removeMedia,
      },
      {
        kind: 'surface',
        key: 'summary',
        label: 'Incident summary',
        sizing: 'content',
        renderedContent: <View testID="row-remove-surface-content" />,
        testID: 'row-remove-surface',
        removeAccessibilityLabel: 'Remove incident summary',
        onRemove: removeSurface,
      },
    ] satisfies readonly AgentInputAttachmentsRowItem[];

    const screen = await renderScreen(
      <AgentInputAttachmentsRow items={items} />,
    );
    const removals = [
      ['row-remove-badge-remove', 'Remove issue 42', removeBadge],
      [
        'agent-input-attachment-remove:screenshot',
        'Remove screenshot',
        removeMedia,
      ],
      ['row-remove-surface-remove', 'Remove incident summary', removeSurface],
    ] as const;

    for (const [testID, label, handler] of removals) {
      const remove = screen.findByTestId(testID);
      expect(remove?.props.role).toBe('button');
      expect(remove?.props.accessibilityLabel).toBe(label);
      const drawn = testID === 'agent-input-attachment-remove:screenshot'
        ? readHitArea(screen.findHostByTestId(testID)!).drawn : { width: 16, height: 16 };
      const area = await layoutHitArea(() => screen.findHostByTestId(testID), drawn);
      expect(area.width).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      expect(area.height).toBeGreaterThanOrEqual(HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE);
      await screen.pressByTestIdAsync(testID);
      expect(handler).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps host removal available while an upload is in progress', async () => {
    const onRemove = vi.fn();
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[
          {
            kind: 'media',
            key: 'uploading-image',
            label: 'Uploading screenshot',
            media: 'image',
            preview: {
              kind: 'image',
              uri: 'https://example.test/uploading.png',
            },
            status: 'uploading',
            uploadProgress: { uploadedBytes: 32, totalBytes: 100 },
            onRemove,
          },
        ]}
      />,
    );

    const remove = screen.findByTestId(
      'agent-input-attachment-remove:uploading-image',
    );
    expect(remove?.props.disabled).not.toBe(true);
    await screen.pressByTestIdAsync(
      'agent-input-attachment-remove:uploading-image',
    );
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('shows an uploading picture as uploading before its size is known, and only then its percentage', async () => {
    const picture = (
      key: string,
      uploadProgress?: { uploadedBytes: number; totalBytes: number },
    ) => ({
      kind: 'media' as const,
      key,
      label: key,
      media: 'image' as const,
      preview: {
        kind: 'image' as const,
        uri: `https://example.test/${key}.png`,
      },
      status: 'uploading' as const,
      ...(uploadProgress ? { uploadProgress } : {}),
    });
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[
          picture('starting'),
          picture('measured', { uploadedBytes: 32, totalBytes: 100 }),
        ]}
      />,
    );
    expect(
      screen.findByTestId('agent-input-attachment-uploading:starting'),
    ).toBeTruthy();
    expect(
      screen.findByTestId('agent-input-attachment-uploading:measured'),
    ).toBeTruthy();
    expect(screen.findByTestId('agent-input-attachment-upload-progress:measured')?.props['aria-label']).toBe('measured, 32%');
  });

  it('does not activate an attachment preview when its host removal is pressed', async () => {
    const onPress = vi.fn();
    const onRemove = vi.fn();
    const onFallbackPress = vi.fn();
    const onFallbackRemove = vi.fn();
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[
          {
            kind: 'badge',
            key: 'previewable-badge',
            label: 'Previewable context',
            testID: 'previewable-badge',
            onPress,
            onRemove,
          },
          {
            kind: 'media',
            key: 'previewable-fallback',
            label: 'Previewable fallback',
            media: 'video',
            testID: 'previewable-fallback',
            removeTestID: 'previewable-fallback-remove',
            onPress: onFallbackPress,
            onRemove: onFallbackRemove,
          },
        ]}
      />,
    );

    expect(
      screen.findByTestId('previewable-badge')?.props.role,
    ).not.toBe('button');
    expect(
      screen.findByTestId('previewable-badge-preview')?.props.role,
    ).toBe('button');
    expect(
      screen.findByTestId('previewable-fallback')?.props.role,
    ).not.toBe('button');
    expect(
      screen.findByTestId('previewable-fallback-preview')?.props
        .role,
    ).toBe('button');
    await screen.pressByTestIdAsync('previewable-badge-remove');
    await screen.pressByTestIdAsync('previewable-fallback-remove');

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
    expect(onFallbackRemove).toHaveBeenCalledTimes(1);
    expect(onFallbackPress).not.toHaveBeenCalled();
  });

  it.each(['web', 'android'] as const)('returns a modal picker to its badge, then a surviving attachment or Composer when the picker removed it on %s', async (platform) => {
    attachmentRowPlatform.os = platform;
    let returnRef: FocusReturnRef;
    let remove: (key: string) => void = () => {};
    const focusComposer = vi.fn();
    function Harness(): React.ReactElement {
      const [keys, setKeys] = React.useState(['first', 'second']);
      remove = (key) => setKeys((current) => current.filter((value) => value !== key));
      return <AgentInputAttachmentsRow
        items={keys.map((key) => ({ kind: 'badge', key, label: key, testID: `modal-${key}`,
          onPress: (context) => { returnRef = context?.focusReturnRef; },
        }))}
        onRequestComposerFocus={focusComposer}
      />;
    }
    const screen = await renderScreen(<Harness />);
    await screen.pressByTestIdAsync('modal-first-preview');
    expect(restoreFocusToBestTarget(returnRef)).toBe(true);
    expect(attachmentRowFocus.focusedTestIDs).toEqual(['modal-first-preview']);

    // The mounted picker applies an attachment transaction, bypassing the
    // badge's remove button, then closes after its original trigger is gone.
    await act(async () => { remove('first'); });
    expect(restoreFocusToBestTarget(returnRef)).toBe(true);
    expect(attachmentRowFocus.focusedTestIDs).toEqual(['modal-first-preview', 'modal-second-preview']);
    expect(focusComposer).not.toHaveBeenCalled();

    await act(async () => { remove('second'); });
    expect(restoreFocusToBestTarget(returnRef)).toBe(true);
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });

  it('uses host preview affordances for adapter media and custom surfaces while retaining error feedback', async () => {
    const onMediaPreview = vi.fn();
    const onSurfacePreview = vi.fn();
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'media',
              key: 'adapter-image',
              label: 'Adapter image',
              media: 'image',
              preview: {
                kind: 'image',
                uri: 'https://example.test/adapter.png',
              },
              onPress: onMediaPreview,
            },
            {
              kind: 'surface',
              key: 'preview-surface',
              label: 'Incident summary',
              sizing: 'content',
              renderedContent: <View testID="row-preview-surface-content" />,
              testID: 'row-preview-surface',
              onPress: onSurfacePreview,
            },
            {
              kind: 'badge',
              key: 'stalled-badge',
              label: 'Stalled context',
              status: 'error',
              error: 'Context could not be prepared',
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      />,
    );

    await screen.pressByTestIdAsync(
      'agent-input-attachment-image:adapter-image',
    );
    expect(onMediaPreview).toHaveBeenCalledTimes(1);

    await screen.pressByTestIdAsync('row-preview-surface-preview');
    expect(onSurfacePreview).toHaveBeenCalledTimes(1);
    expect(
      screen.findByTestId('agent-input-attachment-error:stalled-badge'),
    ).toBeTruthy();
  });

  it('says nothing unavailable in the accessible name when no reason is known (D4)', async () => {
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[{ kind: 'badge', key: 'plain', label: 'Deploy of 302cf72 failed', availability: 'unavailable', testID: 'plain' }] satisfies readonly AgentInputAttachmentsRowItem[]}
      />,
    );
    expect(screen.tree.root.findAll((node) => typeof node.props.accessibilityLabel === 'string'
      && node.props.accessibilityLabel.includes('common.unavailable'))).toHaveLength(0);
  });

  it('names an unreadable item quietly, with its reason only in its label, and still alarms an invalid one', async () => {
    const onRemove = vi.fn();
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={
          [
            {
              kind: 'badge',
              key: 'unavailable-issue',
              label: 'Unavailable issue',
              availability: 'unavailable',
              availabilityReason: 'The source could not be read',
              testID: 'unavailable-issue',
              removeAccessibilityLabel: 'Remove unavailable issue',
              onRemove: () => onRemove('unavailable'),
            },
            {
              kind: 'badge',
              key: 'invalid-issue',
              label: 'Invalid issue',
              availability: 'invalid',
              testID: 'invalid-issue',
              removeAccessibilityLabel: 'Remove invalid issue',
              onRemove: () => onRemove('invalid'),
            },
          ] satisfies readonly AgentInputAttachmentsRowItem[]
        }
      />,
    );

    // An item that cannot be read right now keeps its last-known name: no red alarm on the chip.
    expect(
      screen.findByTestId('agent-input-attachment-error:unavailable-issue'),
    ).toBeFalsy();
    expect(
      screen.tree.root.findAll((node) => node.props.accessibilityLabel === 'Unavailable issue: The source could not be read').length,
    ).toBeGreaterThan(0);
    expect(
      screen.findByTestId('agent-input-attachment-error:invalid-issue')?.props,
    ).toMatchObject({
      accessibilityLabel: 'errors.invalidFormat',
      accessibilityRole: 'alert',
    });
    expect(
      screen.findByTestId('unavailable-issue-remove')?.props.accessibilityLabel,
    ).toBe('Remove unavailable issue');
    expect(
      screen.findByTestId('invalid-issue-remove')?.props.accessibilityLabel,
    ).toBe('Remove invalid issue');

    await screen.pressByTestIdAsync('unavailable-issue-remove');
    await screen.pressByTestIdAsync('invalid-issue-remove');

    expect(onRemove).toHaveBeenCalledWith('unavailable');
    expect(onRemove).toHaveBeenCalledWith('invalid');
  });

  it('closes a contentless attachment preview through dismissal and host removal', async () => {
    const onRemove = vi.fn();
    const renderPreviewPopover = vi.fn(
      (
        ctx: Readonly<{
          open: boolean;
          anchorRef: React.RefObject<any>;
          onRequestClose: () => void;
        }>,
      ) =>
        ctx.open
          ? React.createElement('AttachmentPreviewPopover', {
              testID: 'row-rendered-preview-popover',
              anchorRef: ctx.anchorRef,
              onRequestClose: ctx.onRequestClose,
            })
          : null,
    );
    const screen = await renderScreen(
      <AgentInputAttachmentsRow
        items={[
          {
            kind: 'badge',
            key: 'plugin-issue',
            label: 'Issue 42',
            testID: 'row-rendered-preview',
            renderPreviewPopover,
            onRemove,
          },
        ]}
      />,
    );

    expect(screen.findByTestId('row-rendered-preview-popover')).toBeNull();
    const preview = screen.findByTestId('row-rendered-preview-preview');
    expect(preview).toBeTruthy();
    act(() => {
      preview?.props.onPress?.({} as never);
    });

    const popover = screen.findByTestId('row-rendered-preview-popover');
    expect(popover?.props.anchorRef).toBeTruthy();
    expect(renderPreviewPopover).toHaveBeenCalledWith(
      expect.objectContaining({ open: true }),
    );
    act(() => {
      popover?.props.onRequestClose();
    });
    expect(screen.findByTestId('row-rendered-preview-popover')).toBeNull();

    act(() => {
      preview?.props.onPress?.({} as never);
    });
    expect(screen.findByTestId('row-rendered-preview-popover')).toBeTruthy();
    await screen.pressByTestIdAsync('row-rendered-preview-remove');
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('row-rendered-preview-popover')).toBeNull();
  });

  it('retires an open preview when the exact renderer interaction is replaced', async () => {
    const renderPreviewPopoverA = vi.fn(
      (
        ctx: Readonly<{
          open: boolean;
          anchorRef: React.RefObject<any>;
          onRequestClose: () => void;
        }>,
      ) =>
        ctx.open
          ? React.createElement('AttachmentPreviewPopover', {
              testID: 'row-generation-a-preview',
              anchorRef: ctx.anchorRef,
              onRequestClose: ctx.onRequestClose,
            })
          : null,
    );
    const renderPreviewPopoverB = vi.fn(
      (
        ctx: Readonly<{
          open: boolean;
          anchorRef: React.RefObject<any>;
          onRequestClose: () => void;
        }>,
      ) =>
        ctx.open
          ? React.createElement('AttachmentPreviewPopover', {
              testID: 'row-generation-b-preview',
              anchorRef: ctx.anchorRef,
              onRequestClose: ctx.onRequestClose,
            })
          : null,
    );
    const item = (
      renderPreviewPopover: typeof renderPreviewPopoverA,
    ): AgentInputAttachmentsRowItem => ({
      kind: 'badge',
      key: 'plugin-issue',
      label: 'Issue 42',
      testID: 'row-generation-preview',
      renderPreviewPopover,
    });
    const screen = await renderScreen(
      <AgentInputAttachmentsRow items={[item(renderPreviewPopoverA)]} />,
    );

    act(() => {
      screen
        .findByTestId('row-generation-preview-preview')
        ?.props.onPress?.({} as never);
    });
    expect(screen.findByTestId('row-generation-a-preview')).toBeTruthy();

    await act(async () => {
      screen.tree.update(
        <AgentInputAttachmentsRow items={[item(renderPreviewPopoverB)]} />,
      );
    });

    expect(screen.findByTestId('row-generation-a-preview')).toBeNull();
    expect(screen.findByTestId('row-generation-b-preview')).toBeNull();
    expect(renderPreviewPopoverB).not.toHaveBeenCalledWith(
      expect.objectContaining({ open: true }),
    );
  });
});
