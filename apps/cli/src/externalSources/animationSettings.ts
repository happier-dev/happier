/** Canonical Codex v2 atlas rows, shared by Node and the sandboxed renderer. */
export const animationKeys = ['idle','running-right','running-left','waving','jumping','failed','waiting','running','completed'] as const;
export type AnimationKey = typeof animationKeys[number];
export type AnimationSpeeds = Partial<Record<AnimationKey,number>>;
export function validateAnimationKey(value:unknown):AnimationKey {
 if(typeof value!=='string'||!(animationKeys as readonly string[]).includes(value))throw new Error('Invalid animation key');
 return value as AnimationKey;
}
export function validateAnimationSpeed(value:unknown):number {
 if(typeof value!=='number'||!Number.isFinite(value)||value<0.25||value>3)throw new Error('Animation speed must be between 0.25 and 3');
 return value;
}
export function validateAnimationSpeeds(value:unknown):AnimationSpeeds {
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw new Error('Invalid animation speeds');
 return Object.fromEntries(Object.entries(value).map(([key,speed])=>[validateAnimationKey(key),validateAnimationSpeed(speed)]));
}
export function animationSpeed(speeds:AnimationSpeeds,key:AnimationKey):number {
 const value=Object.hasOwn(speeds,key)?speeds[key]:undefined;
 return typeof value==='number'&&Number.isFinite(value)&&value>=0.25&&value<=3?value:1;
}
