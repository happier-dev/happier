import { useState } from 'react';
import { Button, FlowSheet, ModalCardFooterActions, Select } from '@happier-dev/plugin-ui';

import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import type { DesignFramePresetId } from './designNativeActions.js';

const formats = [
  { value: 'default', label: 'Desktop and phone' },
  ...DESIGN_FRAME_PRESETS.map(({ id, name, width, height }) => ({
    value: id,
    label: name,
    description: `${width} × ${height}`,
  })),
] as const;

export function DesignCreateWorkSheet({ onClose, onCreate }: Readonly<{
  onClose(): void;
  onCreate(presetId?: DesignFramePresetId): void;
}>) {
  const [presetId, setPresetId] = useState<DesignFramePresetId>();
  return (
    <FlowSheet
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title="Create a design"
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose }}>
          <Button title="Create design" variant="primary" onPress={() => onCreate(presetId)} />
        </ModalCardFooterActions>
      )}
    >
      <Select
        label="Format"
        options={formats}
        value={presetId ?? 'default'}
        onChange={(value) => setPresetId(DESIGN_FRAME_PRESETS.find(({ id }) => id === value)?.id)}
      />
    </FlowSheet>
  );
}
