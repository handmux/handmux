type RequestScope = 'adoption' | 'adopt' | 'role' | 'task' | 'terminal' | 'agent-send';

let sequence = 0;

// Client-side idempotency keys only. Never use these as credentials or secrets.
export function createRequestId(scope: RequestScope): string {
  const nonce = Math.random().toString(36).slice(2) || '0';
  return `${scope}-${Date.now()}-${(++sequence).toString(36)}-${nonce}`;
}
