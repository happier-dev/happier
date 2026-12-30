import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { VoiceVisualGuidanceRenderer } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AnnotatorCanvas } from '@/components/ui/media/annotation/AnnotatorCanvas.web';
import { AnnotatorPalette } from '@/components/ui/media/annotation/AnnotatorPalette';
import { ImageMarksSvg } from '@/components/ui/media/annotation/MarkShape.web';
import { createImageAnnotator } from '@/components/ui/media/annotation';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { t } from '@/text';
import { connectRegisteredDesktopGuidancePresenter } from '@/voice/visual/registerVoiceVisualFeature';

export function DesktopVoiceGuidanceOverlay(): React.ReactElement | null {
    const [snapshot, setSnapshot] = React.useState<VoiceVisualGuidanceRenderer | null>(null);
    React.useEffect(() => {
        let stop: (() => void) | null = null;
        let disposed = false;
        void connectRegisteredDesktopGuidancePresenter(next => {
            if (!disposed) setSnapshot(next);
        }).then(unsubscribe => {
            if (disposed) unsubscribe?.();
            else stop = unsubscribe;
        }, () => {});
        return () => { disposed = true; stop?.(); };
    }, []);

    return snapshot ? <PresentedGuidance key={snapshot.pictureKey} snapshot={snapshot} /> : null;
}

function PresentedGuidance({ snapshot }: Readonly<{ snapshot: VoiceVisualGuidanceRenderer }>) {
    const { mode, painted } = snapshot;
    React.useEffect(() => {
        // The native panel stays transparent until the presenter has committed its first frame.
        let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(painted); });
        return () => cancelAnimationFrame(frame);
    }, [painted]);
    useEscapeLayer({
        priority: ESCAPE_LAYER_PRIORITIES.overlay,
        enabled: mode !== null,
        onEscape: () => { snapshot.finish(); return true; },
    });

    return (
        <div data-testid="voice-guidance-target" role={mode ? 'group' : undefined}
            aria-label={mode ? t('browserContext.editor.title') : undefined}
            style={{ position: 'absolute', inset: 0 }}>
            <ImageMarksSvg document={snapshot.assistantDocument} testID="voice-guidance-assistant" />
            {mode === 'draw'
                ? <GuidanceAnnotator snapshot={snapshot} />
                : <ImageMarksSvg document={snapshot.personDocument} testID="voice-guidance-person" />}
            {mode === 'point' ? (
                <div data-testid="voice-guidance-point-surface"
                    onClick={event => snapshot.point({ x: event.clientX, y: event.clientY }, event.currentTarget.getBoundingClientRect())}
                    style={{ position: 'absolute', inset: 0, cursor: 'crosshair' }} />
            ) : null}
            {mode === 'point' ? (
                <div style={capsulePosition}><DoneButton finish={snapshot.finish} /></div>
            ) : null}
        </div>
    );
}

function GuidanceAnnotator({ snapshot }: Readonly<{ snapshot: VoiceVisualGuidanceRenderer }>) {
    const [annotator] = React.useState(() => createImageAnnotator({
        source: { uri: '', ...snapshot.personDocument.image },
        initial: snapshot.personDocument,
        tools: { crop: false },
        onDocumentChange: snapshot.edit,
    }));
    React.useLayoutEffect(() => annotator.receiveDocument(snapshot.personDocument), [snapshot.personDocument, annotator]);

    return (
        <>
            <AnnotatorCanvas annotator={annotator} />
            <div style={capsulePosition}>
                <View style={styles.capsule}>
                    <AnnotatorPalette annotator={annotator} layout="bar" surface="glass" />
                    <DoneButton finish={snapshot.finish} />
                </View>
            </div>
        </>
    );
}

function DoneButton({ finish }: Readonly<{ finish(): void }>) {
    return <RoundButton testID="voice-guidance-done" size="small" display="inverted" title={t('common.done')} onPress={finish} />;
}

const capsulePosition = { position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)' } as const;

const styles = StyleSheet.create(theme => ({
    capsule: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
