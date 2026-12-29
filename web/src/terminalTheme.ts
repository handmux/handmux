import { createContext } from 'react';
import type { ITheme } from '@xterm/xterm';
import type { ChatTone } from './storage.js';
import './terminalTheme.css';

export const TerminalToneContext = createContext<ChatTone>('classic');

const classic = {
  // Declare every base colour explicitly.  Browsers with forced dark mode can otherwise
  // reinterpret xterm's default canvas/palette and turn normal ANSI output into black-on-black.
  foreground: '#e6e6e6',
  background: '#1a1b1e',
  cursor: '#e6e6e6',
  cursorAccent: '#1a1b1e',
  black: '#4b5058',
  red: '#ff7b72',
  green: '#56d364',
  yellow: '#e3b341',
  blue: '#6cb6ff',
  magenta: '#d2a8ff',
  cyan: '#76e3ea',
  white: '#e6edf3',
  brightBlack: '#8b949e',
  brightRed: '#ffa198',
  brightGreen: '#7ee787',
  brightYellow: '#f2cc60',
  brightBlue: '#a5d6ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#b3f0ff',
  brightWhite: '#ffffff',
  selectionBackground: 'rgba(10,132,255,0.9)',
  selectionForeground: '#ffffff',
};

const light = {
  foreground: '#2c2a20', background: '#f4efe1', cursor: '#6d470e', cursorAccent: '#fffdf6',
  black: '#20201d', red: '#ab3525', green: '#27642c', yellow: '#805309', blue: '#2459a5',
  magenta: '#893f8b', cyan: '#106567', white: '#ded7c7', brightBlack: '#706856',
  brightRed: '#b72825', brightGreen: '#126c40', brightYellow: '#915200', brightBlue: '#115cb6',
  brightMagenta: '#903775', brightCyan: '#00696c', brightWhite: '#fffdf6',
  selectionBackground: '#795422', selectionForeground: '#ffffff',
};

const themes = {
  classic,
  dusk: {
    ...classic,
    foreground: '#f6f1e7', background: '#151109', cursor: '#f4a84c', cursorAccent: '#151109',
    red: '#ff9580', green: '#a6cf83', yellow: '#f4b65c', blue: '#87baff',
    magenta: '#e7a2df', cyan: '#77d3cf', white: '#f6f1e7', brightBlack: '#a69a8a',
    selectionBackground: '#80582a',
  },
  ink: {
    ...classic,
    foreground: '#ece6d4', background: '#0e0f0b', cursor: '#ffb454', cursorAccent: '#0e0f0b',
    red: '#ff9079', green: '#b5cf71', yellow: '#e9c164', blue: '#89bbff',
    magenta: '#dea1eb', cyan: '#7cdaba', white: '#ece6d4', brightBlack: '#a29d85',
    selectionBackground: '#695a30',
  },
  light,
  pure: {
    ...light,
    foreground: '#20232a', background: '#ffffff', cursor: '#155ebb', cursorAccent: '#ffffff',
    black: '#20232a', white: '#e2e6eb', brightBlack: '#626977', brightWhite: '#ffffff',
    selectionBackground: '#155ebb',
  },
} satisfies Record<ChatTone, ITheme>;

export function terminalAppearance(tone: ChatTone) {
  // Full-colour output can carry a dark terminal's near-white text onto paper.
  // xterm adjusts only the painted glyph, leaving the underlying ANSI cells intact.
  return { theme: themes[tone], minimumContrastRatio: tone === 'light' || tone === 'pure' ? 4.5 : 1 };
}
