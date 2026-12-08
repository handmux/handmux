import { terminalSessionNameParts, type TerminalSessionIdentity } from '../terminalSessions.js';

export default function TerminalSessionName({ session }: { session: TerminalSessionIdentity }) {
  const { name, badge } = terminalSessionNameParts(session);
  return (
    <span className="terminal-session-name">
      {badge && <span className="terminal-session-backend-badge">{badge}</span>}
      {name && badge && ' '}
      {name && <span className="terminal-session-name-text">{name}</span>}
    </span>
  );
}
