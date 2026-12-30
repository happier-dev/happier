import type { ReactElement } from 'react';

export function PixelatedPicture({ fallback }: Readonly<{ fallback: ReactElement }>) {
    return fallback;
}
