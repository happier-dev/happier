import * as React from 'react';
import { Button, Menu, Row, Status, usePluginTranslation } from '@happier-dev/plugin-ui';

import type { TriageConfigureSourceOfferV1 } from './configureSources.js';

const offerId = (offer: TriageConfigureSourceOfferV1) => `${offer.destination.pluginId}/${offer.destination.localId}`;

/**
 * The one control that connects a source: one source is one action, named after it; more than one is a choice, so the
 * action opens it. A menu of the sources, never a wall of equal buttons that leaves the reader to find the one they
 * came for.
 */
export function TriageAddSourceControl({ offers, label, nameOne, open, onOpenChange, connecting, onConnect, leads = false }: Readonly<{
  offers: readonly TriageConfigureSourceOfferV1[];
  /** The action when there is a choice of sources. */
  label: string;
  /** The action when there is only this one. */
  nameOne: (displayName: string) => string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connecting: TriageConfigureSourceOfferV1 | null;
  onConnect: (offer: TriageConfigureSourceOfferV1) => void;
  /** Connecting is what the page asks for, so the control leads its actions. */
  leads?: boolean;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const only = offers.length === 1 ? offers[0] : undefined;
  if (offers.length === 0) return null;
  if (only !== undefined) return (
    <Row>
      <Button title={nameOne(only.displayName)} variant={leads ? 'primary' : 'secondary'} busy={connecting !== null} onPress={() => onConnect(only)} />
    </Row>
  );
  return (
    <Row>
      <Menu
        open={open}
        onOpenChange={onOpenChange}
        trigger={label}
        triggerAccessibilityLabel={label}
        triggerAppearance={leads ? 'primary' : 'control'}
        items={offers.map((offer) => ({ id: offerId(offer), label: offer.displayName }))}
        onSelect={(id) => {
          const offer = offers.find((candidate) => offerId(candidate) === id);
          if (offer !== undefined) onConnect(offer);
        }}
      />
      {connecting === null ? null : (
        <Status tone="muted" pulsing label={text('plugins.triage.surface.sources.connecting', 'Connecting {name}', { name: connecting.displayName })} />
      )}
    </Row>
  );
}
