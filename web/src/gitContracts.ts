export interface GitRepo {
  name: string;
  path: string;
  branch: string;
  dirty: boolean;
}

export interface GitStats {
  path: string;
  added?: number;
  removed?: number;
  stagedAdded?: number;
  stagedRemoved?: number;
}

export interface GitChange extends GitStats {
  oldPath?: string;
  x: string;
  y: string;
}

export interface GitCommitSummary {
  hash: string;
  short: string;
  subject: string;
  author: string;
  relDate: string;
}

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  upstreamGone: boolean;
  ahead: number;
  behind: number;
}

const diffKinds = ['binary', 'empty', 'metadata', 'missing', 'link', 'conflict', 'large'] as const;

export interface GitDiffResponse {
  stamp?: string;
  kind?: typeof diffKinds[number];
  diff: string;
  truncated: boolean;
}

export interface GitCommitDetail {
  merge?: boolean;
  message: string;
  files: GitChange[];
}

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
);

const invalid = (endpoint: string): never => {
  throw new Error(`${endpoint} returned an invalid response`);
};

const parseArray = <T>(
  response: unknown,
  key: string,
  endpoint: string,
  parseItem: (value: unknown) => T,
): T[] => {
  const record = recordOf(response);
  const values = record?.[key];
  if (!Array.isArray(values)) return invalid(endpoint);
  return values.map(parseItem);
};

const parseRepo = (value: unknown): GitRepo => {
  const repo = recordOf(value);
  if (!repo
    || typeof repo.path !== 'string'
    || !(repo.name === undefined || typeof repo.name === 'string')
    || !(repo.branch === undefined || typeof repo.branch === 'string')
    || !(repo.dirty === undefined || typeof repo.dirty === 'boolean')) return invalid('git/repos');
  return {
    name: repo.name ?? repo.path.split('/').filter(Boolean).at(-1) ?? repo.path,
    path: repo.path,
    branch: repo.branch ?? 'HEAD',
    dirty: repo.dirty ?? false,
  };
};

const parseStats = (value: unknown): GitStats => {
  const item = recordOf(value);
  if (!item || typeof item.path !== 'string') return invalid('git/stats');
  const result: GitStats = { path: item.path };
  for (const key of ['added', 'removed', 'stagedAdded', 'stagedRemoved'] as const) {
    const n = item[key];
    if (n === undefined) continue;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return invalid('git/stats');
    result[key] = n;
  }
  return result;
};

export const parseGitStats = (response: unknown): GitStats[] => (
  parseArray(response, 'stats', 'git/stats', parseStats)
);

export function parseGitSummary(response: unknown): { added: number; removed: number } | null {
  const summary = recordOf(response)?.summary;
  if (summary == null) return null;
  const { added, removed } = recordOf(summary) ?? {};
  if (typeof added !== 'number' || !Number.isSafeInteger(added) || added < 0
    || typeof removed !== 'number' || !Number.isSafeInteger(removed) || removed < 0) return invalid('git/stats');
  return { added, removed };
}

const parseChange = (value: unknown): GitChange => {
  const change = recordOf(value);
  if (!change
    || typeof change.x !== 'string'
    || typeof change.y !== 'string'
    || (change.oldPath !== undefined && typeof change.oldPath !== 'string')
    || typeof change.path !== 'string') return invalid('git change');
  return { ...parseStats(change), x: change.x, y: change.y, ...(change.oldPath && { oldPath: change.oldPath }) };
};

const parseCommitSummary = (value: unknown): GitCommitSummary => {
  const commit = recordOf(value);
  if (!commit
    || typeof commit.hash !== 'string'
    || typeof commit.short !== 'string'
    || typeof commit.subject !== 'string'
    || typeof commit.author !== 'string'
    || typeof commit.relDate !== 'string') return invalid('git/log');
  return {
    hash: commit.hash,
    short: commit.short,
    subject: commit.subject,
    author: commit.author,
    relDate: commit.relDate,
  };
};

const parseBranch = (value: unknown): GitBranch => {
  const branch = recordOf(value);
  if (!branch
    || typeof branch.name !== 'string'
    || typeof branch.current !== 'boolean'
    || !(branch.upstream === undefined || branch.upstream === null || typeof branch.upstream === 'string')
    || !(branch.upstreamGone === undefined || typeof branch.upstreamGone === 'boolean')
    || !(branch.ahead === undefined || (typeof branch.ahead === 'number' && Number.isFinite(branch.ahead)))
    || !(branch.behind === undefined || (typeof branch.behind === 'number' && Number.isFinite(branch.behind)))) {
    return invalid('git/branches');
  }
  return {
    name: branch.name,
    current: branch.current,
    upstream: branch.upstream ?? null,
    upstreamGone: branch.upstreamGone ?? false,
    ahead: branch.ahead ?? 0,
    behind: branch.behind ?? 0,
  };
};

export const parseGitRepos = (response: unknown): GitRepo[] => (
  parseArray(response, 'repos', 'git/repos', parseRepo)
);

export const parseGitStatus = (response: unknown): GitChange[] => (
  parseArray(response, 'changes', 'git/status', parseChange)
);

export const parseGitLog = (response: unknown): GitCommitSummary[] => (
  parseArray(response, 'commits', 'git/log', parseCommitSummary)
);

export const parseGitBranches = (response: unknown): GitBranch[] => (
  parseArray(response, 'branches', 'git/branches', parseBranch)
);

export function parseGitDiff(response: unknown): GitDiffResponse {
  const diff = recordOf(response);
  if (!diff || typeof diff.diff !== 'string' || typeof diff.truncated !== 'boolean') {
    return invalid('git/diff');
  }
  const kind = diffKinds.find(value => value === diff.kind);
  if (diff.kind !== undefined && !kind) return invalid('git/diff');
  const { stamp } = diff;
  if (stamp !== undefined && (typeof stamp !== 'string' || !stamp)) return invalid('git/diff');
  return { diff: diff.diff, truncated: diff.truncated, ...(kind && { kind }), ...(stamp && { stamp }) };
}

export function parseGitCommit(response: unknown): GitCommitDetail {
  const commit = recordOf(response);
  if (!commit || typeof commit.message !== 'string' || !Array.isArray(commit.files)) {
    return invalid('git/commit');
  }
  if (commit.merge !== undefined && typeof commit.merge !== 'boolean') return invalid('git/commit');
  return { message: commit.message, files: commit.files.map(parseChange), ...(commit.merge && { merge: true }) };
}

export function parseGitBranchList(response: unknown) {
  const names = (field: string): string[] => {
    const value = recordOf(response)?.[field];
    // Older servers only returned the local branches.
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item)) return invalid('git/branches');
    return value;
  };
  return {
    branches: parseGitBranches(response),
    remoteBranches: names('remoteBranches'),
    remotes: names('remotes'),
  };
}
