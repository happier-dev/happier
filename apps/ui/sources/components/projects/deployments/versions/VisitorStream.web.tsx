import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import type { VisitorStreamProps } from './VisitorStream';
import {
    VISITOR_DOT_COUNT,
    visitorStreamDot,
    visitorStreamDotOpacity,
    visitorStreamHeightPx,
    visitorStreamLaneAt,
    visitorStreamLanes,
    visitorStreamX,
} from './visitorStreamGeometry';

const RUN_MS = 2600;
const SHIFT_MS = 420;

type Dot = { across: number; down: number; speed: number; radius: number; lane: number };

/** The stream in a browser: it runs only while the page is looked at and the picture is on screen, and never with reduced motion. */
export const VisitorStream = React.memo(function VisitorStream({ shares, widthPx, weights, active }: VisitorStreamProps) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const height = visitorStreamHeightPx(widthPx);
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const shownRef = React.useRef<readonly number[]>(shares);
    const dotsRef = React.useRef<Dot[] | null>(null);
    const running = active && !reducedMotion;

    React.useEffect(() => {
        const canvas = canvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context || widthPx <= 0) return;
        const scale = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(widthPx * scale);
        canvas.height = Math.round(height * scale);
        // The theme's colours may be custom properties; the element resolves them.
        const style = getComputedStyle(canvas);
        const ink = style.color;
        const pale = style.outlineColor;
        if (shownRef.current.length !== shares.length || !running) {
            shownRef.current = shares;
            dotsRef.current = null;
        }
        const firstLanes = visitorStreamLanes(shownRef.current, widthPx, weights);
        const dots = dotsRef.current ??= Array.from({ length: VISITOR_DOT_COUNT }, (_, index) => {
            const { across, down, speed, radius, place } = visitorStreamDot(index);
            return { across, down, speed, radius, lane: visitorStreamLaneAt(firstLanes, place) };
        });
        const fade = context.createLinearGradient(0, 0, 0, height);
        // The same colour without its strength: "transparent" is black there and would darken the way.
        fade.addColorStop(0, pale.replace(/^rgba?\(([^,]+,[^,]+,[^,)]+).*$/, 'rgba($1, 0)'));
        fade.addColorStop(0.25, pale);
        fade.addColorStop(1, pale);
        let place = 0.3;
        const paint = (elapsed: number) => {
            shownRef.current = shownRef.current.map((share, index) => {
                const target = shares[index]!;
                return Math.abs(target - share) < 0.1 ? target : share + (target - share) * Math.min(1, elapsed / SHIFT_MS);
            });
            const lanes = visitorStreamLanes(shownRef.current, widthPx, weights);
            context.setTransform(scale, 0, 0, scale, 0, 0);
            context.clearRect(0, 0, widthPx, height);
            context.fillStyle = fade;
            for (const lane of lanes) {
                if (lane.part < 0.004) continue;
                context.beginPath();
                for (let step = 0; step <= 16; step += 1) context.lineTo(visitorStreamX(lane, 0, step / 16), step / 16 * height);
                for (let step = 16; step >= 0; step -= 1) context.lineTo(visitorStreamX(lane, 1, step / 16), step / 16 * height);
                context.fill();
            }
            context.fillStyle = ink;
            for (const dot of dots) {
                dot.down += elapsed / RUN_MS * dot.speed;
                if (dot.down > 1) {
                    dot.down -= 1;
                    dot.across = 0.04 + ((dot.across + 0.381966) % 1) * 0.92;
                    place = (place + 0.618034) % 1;
                    dot.lane = visitorStreamLaneAt(lanes, place);
                }
                const lane = lanes[dot.lane];
                if (!lane || lane.part < 0.004) continue;
                context.globalAlpha = Math.max(0, visitorStreamDotOpacity(dot.down));
                context.beginPath();
                context.arc(visitorStreamX(lane, dot.across, dot.down), dot.down * height, dot.radius, 0, 7);
                context.fill();
            }
            context.globalAlpha = 1;
        };
        paint(0);
        if (!running) return;
        let frame = 0;
        let last = 0;
        let onScreen = false;
        const run = (at: number) => {
            paint(last === 0 ? 0 : Math.min(50, at - last));
            last = at;
            frame = requestAnimationFrame(run);
        };
        const sync = () => {
            const wanted = onScreen && !document.hidden;
            if (wanted && frame === 0) {
                last = 0;
                frame = requestAnimationFrame(run);
            } else if (!wanted && frame !== 0) {
                cancelAnimationFrame(frame);
                frame = 0;
            }
        };
        const observer = new IntersectionObserver((entries) => {
            onScreen = entries.at(-1)?.isIntersecting === true;
            sync();
        });
        observer.observe(canvas);
        document.addEventListener('visibilitychange', sync);
        return () => {
            observer.disconnect();
            document.removeEventListener('visibilitychange', sync);
            if (frame !== 0) cancelAnimationFrame(frame);
        };
    }, [height, running, shares, theme, weights, widthPx]);

    return <canvas ref={canvasRef} aria-hidden="true" style={{
        display: 'block',
        width: '100%',
        height,
        color: theme.colors.text.primary,
        outlineColor: theme.colors.surface.inset,
        pointerEvents: 'none',
    }} />;
});
