// The few shapes the Live changes scenes draw with on a canvas.
import { TAU } from '../scene.js';

export const box = (c, x, y, w, h, fill, r = 0) => { c.fillStyle = fill; c.beginPath(); if (r) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); c.fill(); };
export const oval = (c, x, y, rx, ry, fill, a = 0) => { c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, rx, ry, a, 0, TAU); c.fill(); };
export const shape = (c, points, fill) => { c.fillStyle = fill; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fill(); };
export const line = (c, points, stroke, width) => { c.strokeStyle = stroke; c.lineWidth = width; c.lineCap = c.lineJoin = 'round'; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
