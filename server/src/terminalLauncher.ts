// Public, fixed terminal presets only. Project launch material and history readers stay on the server.
export interface TerminalLauncher {
  command: string;
  preferred?: boolean;
  legacyCommand?: string;
}

const fixedCommand = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][\w.-]*(?: [\w.-]+)*$/.test(value);

export function isTerminalLauncher(value: unknown): value is TerminalLauncher {
  if (!value || typeof value !== 'object') return false;
  const preset = value as Partial<TerminalLauncher>;
  return fixedCommand(preset.command)
    && (preset.preferred === undefined || typeof preset.preferred === 'boolean')
    && (preset.legacyCommand === undefined || fixedCommand(preset.legacyCommand));
}
