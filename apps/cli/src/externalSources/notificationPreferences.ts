export interface NotificationPreferences {
 enabled: boolean;
 attention: boolean;
 terminal: boolean;
 showTitles: boolean;
}

export function defaultNotifications(): NotificationPreferences {
 return { enabled: false, attention: true, terminal: true, showTitles: false };
}

export function validateNotifications(input: unknown): NotificationPreferences {
 if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected notification preferences');
 const prototype = Object.getPrototypeOf(input);
 if (prototype !== Object.prototype && prototype !== null) throw new Error('Expected plain notification preferences');
 const values = input as Record<string, unknown>;
 const result = defaultNotifications();
 for (const key of ['enabled', 'attention', 'terminal', 'showTitles'] as const) {
  if (!Object.hasOwn(values, key)) continue;
  if (typeof values[key] !== 'boolean') throw new Error(`Invalid notification preference: ${key}`);
  result[key] = values[key];
 }
 return result;
}
