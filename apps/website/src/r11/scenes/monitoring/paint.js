// The few shapes the Monitoring scenes draw with on a canvas, and the people in their streets and queues.
import { TAU } from '../scene.js';

export const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); if (r) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); c.fill(); };
export const dot = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
export const shape = (c, points, fill) => { c.fillStyle = fill; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fill(); };
export const line = (c, points, stroke, width) => { c.strokeStyle = stroke; c.lineWidth = width; c.lineCap = c.lineJoin = 'round'; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
/** The shortest way from one angle to another. */
export const turn = (from, to) => { const d = (to - from) % TAU; return d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d; };
