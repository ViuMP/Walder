/**
 * Main's language is set before any module that freezes a `t()` at import is
 * evaluated (`src/main/language-boot.ts`). That holds only while the boot is
 * the first import of `index.ts` and imports nothing that calls `t()` itself;
 * a later import re-sort would otherwise freeze main in English silently.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const boot = vi.hoisted(() => ({ path: '' }));
vi.mock('electron', () => {
  const app = { getPreferredSystemLanguages: () => ['en-US'] };
  return { default: { app }, app };
});
vi.mock('../src/main/store-path', () => ({ walderStorePath: () => boot.path }));

const SPECIFIER = /^import\s+(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/gm;

function importsOf(path: string): string[] {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
  return [...source.matchAll(SPECIFIER)].map((match) => match[1] as string);
}

describe('main language boot', () => {
  it('is the first import of src/main/index.ts', () => {
    expect(importsOf('main/index.ts')[0]).toBe('./language-boot');
  });

  it('imports only electron, node built-ins, store-path, core/bom, core/strings and core/i18n', () => {
    expect(importsOf('main/language-boot.ts')).toEqual([
      'electron',
      'node:fs',
      './store-path',
      '../core/bom',
      '../core/strings',
      '../core/i18n'
    ]);
    expect(importsOf('main/store-path.ts').every((s) => s.startsWith('node:'))).toBe(true);
    expect(importsOf('core/strings.ts')).toEqual(['./i18n']);
    expect(importsOf('core/bom.ts')).toEqual([]);
  });

  // A file re-saved by a BOM-writing Windows tool: the store reads it, so the
  // boot must too, or Walder starts in the system language for one launch.
  it('reads the language from a settings file that starts with a byte-order mark', async () => {
    boot.path = join(mkdtempSync(join(tmpdir(), 'walder-boot-')), 'walder.json');
    writeFileSync(boot.path, `\uFEFF${JSON.stringify({ language: 'de' })}`, 'utf8');
    vi.resetModules();
    await import('../src/main/language-boot');
    const { language } = await import('../src/core/strings');
    expect(language()).toBe('de');
  });

  it('core/i18n/index.ts imports the tables and nothing else', () => {
    const imports = importsOf('core/i18n/index.ts');
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) expect(specifier, specifier).toMatch(/^\.\/(en|da|zh-CN|hi|es|fr|de)$/);
  });

  it('every page window passes the boot-time language to its page as ?lang=', () => {
    for (const file of ['main/hover-panel.ts', 'main/overlay-window.ts', 'main/settings-window.ts']) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      expect(source, file).toMatch(/pageUrl\(\s*'\w+\.html',\s*`\?lang=\$\{language\(\)\}/);
    }
  });
});
