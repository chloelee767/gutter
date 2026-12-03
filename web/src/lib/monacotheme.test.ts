/// <reference types="node" />
// node:fs, not `?raw`: vitest stubs CSS imports to an empty string.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BG_HOVER_MIX, DARK_THEME, LIGHT_THEME, MONO_FONT, THEME_TOKENS, mixHex } from './monacotheme';

const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const lightBlock = css.slice(0, darkStart);
const darkBlock = css.slice(darkStart, css.indexOf('\n}\n', darkStart));

function cssToken(block: string, name: string): string | undefined {
  return block.match(new RegExp(`\\s${name}:\\s*([^;]+);`))?.[1].trim();
}

describe('Monaco theme', () => {
  it('every THEME_TOKENS value equals the token in app.css', () => {
    for (const [name, hex] of Object.entries(THEME_TOKENS.light)) expect(cssToken(lightBlock, name), name).toBe(hex);
    for (const [name, hex] of Object.entries(THEME_TOKENS.dark)) expect(cssToken(darkBlock, name), name).toBe(hex);
  });

  it('every colour passed to defineTheme is a #hex string', () => {
    for (const theme of [LIGHT_THEME, DARK_THEME]) {
      for (const [key, value] of Object.entries(theme.colors)) expect(value, key).toMatch(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    }
  });

  it('MONO_FONT equals --font-mono in app.css', () => {
    expect(cssToken(lightBlock, '--font-mono')).toBe(MONO_FONT);
  });

  it('BG_HOVER_MIX is the share of --text in --bg-hover', () => {
    expect(cssToken(lightBlock, '--bg-hover')).toBe(`color-mix(in srgb, var(--text) ${BG_HOVER_MIX * 100}%, transparent)`);
  });

  it('mixHex matches color-mix in srgb', () => {
    expect(mixHex('#1f2328', '#ffffff', 0.06)).toBe('#f2f2f2');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});
