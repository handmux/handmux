import { terminalSessionNameParts, type TerminalSessionIdentity } from '../terminalSessions.js';

export default function TerminalSessionName({ session }: { session: TerminalSessionIdentity }) {
  const { name, badge } = terminalSessionNameParts(session);
  return (
    <span className="terminal-session-name">
      {name && <span className="terminal-session-name-text">{name}</span>}
      {name && badge && ' '}
      {badge && <span className="terminal-session-backend-badge">{badge}</span>}
    </span>
  );
}
