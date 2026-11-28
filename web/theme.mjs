// The colours the page draws in: the Ghostty theme this machine runs locally,
// "Apple System Colors Light" (`ghostty +list-themes`). Kept in one place so the
// terminal and the page's own chrome cannot drift apart.
//
// ghostty-web refuses OSC 4, and the redraw asks for no palette (see
// README.md), so these sixteen entries are what a program's colours resolve to.

export const BACKGROUND = '#feffff';
export const FOREGROUND = '#000000';

export const TERMINAL_THEME = {
  background: BACKGROUND,
  foreground: FOREGROUND,
  cursor: '#98989d',
  cursorAccent: '#ffffff',
  selectionBackground: '#abd8ff',
  selectionForeground: FOREGROUND,
  black: '#1a1a1a',
  red: '#cc372e',
  green: '#26a439',
  yellow: '#cdac08',
  blue: '#0869cb',
  magenta: '#9647bf',
  cyan: '#479ec2',
  white: '#98989d',
  brightBlack: '#464646',
  brightRed: '#ff453a',
  brightGreen: '#32d74b',
  brightYellow: '#e5bc00',
  brightBlue: '#0a84ff',
  brightMagenta: '#bf5af2',
  brightCyan: '#69c9f2',
  brightWhite: '#ffffff',
};
