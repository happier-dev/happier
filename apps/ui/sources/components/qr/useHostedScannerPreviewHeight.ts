import { useWindowDimensions } from 'react-native';

/**
 * The camera window's height when a step or question hosts the scanner: about a third of the screen (lab), so the
 * host's status and ways stay in view under it. Pass it to `QrCodeScannerView` as `previewHeight`.
 */
export function useHostedScannerPreviewHeight(): number {
    const { height } = useWindowDimensions();
    return Math.round(height * 0.3);
}
