/**
 * The Explore badge's popover (the attachment's `preview`, as the Annotation badge has): how the next round should
 * differ, and the parts it is inspired by. Every press changes the badge in the composer; nothing is sent from here.
 */
import { useState } from 'react';
import { ComposerSurfaceInputV1Schema, type RenderContext } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  HappierComposerChip,
  Icon,
  Row,
  Select,
  Stack,
  Text,
  defineUiSurface,
  useComposer,
  useComposerView,
  usePluginTheme,
} from '@happier-dev/plugin-ui';
import { useHappierTouchTargetSize } from '@happier-dev/plugin-ui/environment';

import {
  DesignExploreAttachmentValueSchema,
  designExploreBadge,
  designExplorePartKey,
  type DesignExploreAttachmentValue,
} from '../../artifacts/designExplore.js';
import { say, setDesignTranslations } from '../designText.js';

const MODES = () => ({
  approaches: { label: say('plugins.design.ui.approaches', 'Approaches'), line: say('plugins.design.ui.differentAnswersToTheSame', 'Different answers to the same problem.') },
  styles: { label: say('plugins.design.ui.styles', 'Styles'), line: say('plugins.design.ui.sameStructureDifferentVisualTreatments', 'Same structure, different visual treatments.') },
});
const CHIP_GAP = 6;
const CHIP_HEIGHT = 28;
const CHIP_SIDE_REACH = { left: CHIP_GAP / 2, right: CHIP_GAP / 2 };

function DesignExplorePopover({ instanceId, launched, signal }: Readonly<{
  instanceId: string;
  launched: DesignExploreAttachmentValue;
  signal: RenderContext['signal'];
}>) {
  const theme = usePluginTheme();
  const touchTarget = useHappierTouchTargetSize();
  const touchPadding = touchTarget === undefined ? 0 : (touchTarget - CHIP_HEIGHT) / 2;
  const handle = useComposer().current();
  const view = useComposerView(handle);
  const [failure, setFailure] = useState<string | null>(null);
  const snapshot = view.result?.status === 'ready' ? view.result.snapshot : null;
  // The badge in the composer is the one copy of the choice; what the popover opened with only fills its first frame.
  const live = DesignExploreAttachmentValueSchema.safeParse(
    snapshot?.attachments.find((attachment) => attachment.instanceId === instanceId)?.value);
  const value = live.success ? live.data : launched;
  const { mode, parts } = designExploreBadge(value);
  const editable = snapshot?.state.editable !== false;

  async function change(edit: (current: DesignExploreAttachmentValue) => DesignExploreAttachmentValue) {
    if (!handle) return;
    setFailure(null);
    try {
      const read = await handle.read({ signal });
      const current = DesignExploreAttachmentValueSchema.safeParse(read.status === 'ready'
        ? read.snapshot.attachments.find((attachment) => attachment.instanceId === instanceId)?.value : undefined);
      if (read.status !== 'ready' || !current.success) return setFailure(say('plugins.design.ui.exploreIsNoLongerIn', 'Explore is no longer in this message.'));
      const next = edit(current.data);
      const result = await handle.apply({ expectedRevision: read.snapshot.revision, operations: [{
        kind: 'attachment.update',
        instanceId,
        update: { value: projectNativeJsonValueForTransport(next), presentation: { label: designExploreBadge(next).label } },
      }] }, { signal });
      if (result.status !== 'applied') setFailure(say('plugins.design.ui.thatChangeWasntSavedTry', 'That change wasn’t saved. Try again.'));
    } catch {
      if (!signal.aborted) setFailure(say('plugins.design.ui.thatChangeWasntSavedTry', 'That change wasn’t saved. Try again.'));
    }
  }

  return (
    <Stack gap="small" testID="design-explore">
      <Select
        label={say('plugins.design.ui.howTheNextDesignsShould', 'How the next designs should differ')}
        presentation="segmented"
        fill
        disabled={!editable}
        options={Object.entries(MODES()).map(([key, { label }]) => ({ value: key, label }))}
        value={mode}
        onChange={(next) => { void change((current) => ({ ...current, mode: next === 'styles' ? 'styles' : 'approaches' })); }}
        testID="design-explore-mode"
      />
      <Text variant="meta" tone="secondary" value={MODES()[mode].line} />
      <Stack gap="small" style={{ borderTopWidth: 1, borderTopColor: theme.colors.divider, paddingTop: 10 }}>
        <Text variant="meta" emphasis="medium" value={parts.length ? say('plugins.design.ui.inspiredBy', 'Inspired by') : say('plugins.design.ui.noPartsSelected', 'No parts selected')} />
        {parts.length ? (
          <Row wrap gap="none" style={{
            columnGap: CHIP_GAP,
            // Reserve the vertical hit area at the outer edges and between wrapped rows.
            rowGap: Math.max(CHIP_GAP, 2 * touchPadding),
            paddingVertical: touchPadding,
          }}>
            {parts.map((part) => (
              <HappierComposerChip
                key={part.key}
                accessibilityLabel={say('plugins.design.ui.removeFrom', 'Remove {name} from {designName}', { name: part.name, designName: part.designName })}
                disabled={!editable}
                hitReach={CHIP_SIDE_REACH}
                onPress={() => { void change((current) => ({
                  ...current,
                  parts: current.parts.filter(candidate => designExplorePartKey(candidate) !== part.key),
                })); }}
                style={(pressed, focused) => ({
                  flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', minHeight: CHIP_HEIGHT, minWidth: touchTarget,
                  paddingHorizontal: 10, borderRadius: 14, borderWidth: 1,
                  borderColor: focused ? theme.colors.focus : 'transparent',
                  backgroundColor: theme.colors.control, opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text variant="meta" emphasis="medium" value={part.name} numberOfLines={1} />
                <Stack style={{ flexShrink: 1 }}>
                  <Text variant="meta" tone="secondary" value={part.designName} numberOfLines={1} />
                </Stack>
                <Icon name="close" size="small" tone="secondary" />
              </HappierComposerChip>
            ))}
          </Row>
        ) : value.previous.editBrief ? null : (
          <Text variant="meta" tone="secondary"
            value={say('plugins.design.ui.itStartsFromTheLast', 'It starts from the last round’s brief. Select parts in a design to build on them.')} />
        )}
      </Stack>
      {failure ? <Text variant="meta" tone="danger" value={failure} /> : null}
    </Stack>
  );
}

function DesignExploreSurface(context: RenderContext) {
  // Before anything below reads its words.
  setDesignTranslations(context.surface);
  const launch = ComposerSurfaceInputV1Schema.safeParse(context.launchInput);
  const instance = launch.success && launch.data.role === 'attachmentPreview' ? launch.data.instance : null;
  const value = DesignExploreAttachmentValueSchema.safeParse(instance?.value);
  // The same attachment carries a Mix selection, which has nothing to change here.
  if (!instance || !value.success) return <Text variant="meta" tone="secondary" value={say('plugins.design.ui.theseDesignPartsGoWith', 'These design parts go with your message.')} />;
  return <DesignExplorePopover key={instance.instanceId} instanceId={instance.instanceId} launched={value.data} signal={context.signal} />;
}

export const renderSurface = defineUiSurface(DesignExploreSurface);
