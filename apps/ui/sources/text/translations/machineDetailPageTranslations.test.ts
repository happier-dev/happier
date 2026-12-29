import { describe, expect, it } from 'vitest';

import { en } from './en';
import { ca } from './ca';
import { de } from './de';
import { es } from './es';
import { fr } from './fr';
import { it as itLocale } from './it';
import { ja } from './ja';
import { pl } from './pl';
import { pt } from './pt';
import { ru } from './ru';
import { zhHans } from './zh-Hans';
import { zhHant } from './zh-Hant';

const LOCALES = {
  en,
  ca,
  de,
  es,
  fr,
  it: itLocale,
  ja,
  pl,
  pt,
  ru,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant,
};
// Keys the Machine page and Local tools recovery read by their full path.
const MACHINE_PAGE_KEYS = [
  'toolsTab.all',
  'toolsTab.agents',
  'toolsTab.skills',
  'toolsTab.mcp',
  'toolsTab.find',
  'settingsTab.replaceDescription',
  'roles.devicesOff',
];

function resolve(root: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, segment) =>
        node && typeof node === 'object'
          ? (node as Record<string, unknown>)[segment]
          : undefined,
      root,
    );
}

describe('machineDetailPage translations', () => {
  it('resolves Machine page and Local tools recovery keys to text in every locale', () => {
    const unresolved = Object.entries(LOCALES).flatMap(([code, root]) =>
      MACHINE_PAGE_KEYS.flatMap((key) => {
        const value = resolve(root, `machineDetailPage.${key}`);
        return typeof value === 'string' &&
          value.trim() &&
          !value.includes('machineDetailPage.')
          ? []
          : [`${code}: ${key}`];
      }),
    );
    expect(unresolved).toEqual([]);
  });

  it('resolves the maintenance service restart grant label in every locale', () => {
    const unresolved = Object.entries(LOCALES).flatMap(([code, root]) => {
      const value = resolve(root, 'machineMaintenance.grantServiceRestart');
      return typeof value === 'string' && value.trim() ? [] : [code];
    });
    expect(unresolved).toEqual([]);
  });
});
