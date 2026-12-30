import type { ReactNode } from 'react';
import { ItemGroup, Row, Stack, Text } from '@happier-dev/plugin-ui';

/** A named part of one Project Design section: its quiet name and count over its rows, or over what `children` draws. */
export function ProjectDesignGroup({ title, count, open = false, children }: Readonly<{
  title: string;
  count?: number;
  /** The content draws its own surfaces instead of rows. */
  open?: boolean;
  children: ReactNode;
}>) {
  return (
    <Stack gap="small" style={{ paddingTop: 8 }}>
      <Row gap="small">
        <Text variant="meta" tone="secondary" emphasis="semiBold" value={title} />
        {count === undefined ? null : <Text variant="meta" tone="muted" value={`${count}`} />}
      </Row>
      {open ? children : <ItemGroup accessibilityLabel={title}>{children}</ItemGroup>}
    </Stack>
  );
}
