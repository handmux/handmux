// Git viewer and confirmed remote fetch. Each route calls the git data layer and maps its {error,status} to an HTTP
// status (same shape as the docs routes); the layer enforces the under-$HOME containment and validation.
import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import type { GitService } from '../git.js';

interface GitRouteOptions {
  git: GitService;
}

export function gitRoutes({ git }: GitRouteOptions): Router {
  const r = express.Router();
  const q = (value: unknown): string => (typeof value === 'string' ? value : '');

  r.get('/git/worktree', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.worktree(q(req.query.dir));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json({ worktree: out.worktree });
    } catch (e) { return next(e); }
  });
  r.get('/git/worktrees', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.worktrees(q(req.query.repo));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/bases', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.bases(q(req.query.repo));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/compare', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.compare(q(req.query.repo), q(req.query.ref));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/repos', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.detectRepos(q(req.query.dir));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json({ repos: out.repos });
    } catch (e) { return next(e); }
  });
  r.get('/git/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const directory = q(req.query.directory);
      const out = directory ? await git.status(q(req.query.repo), directory) : await git.status(q(req.query.repo));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json({ changes: out.changes });
    } catch (e) { return next(e); }
  });
  r.get('/git/stats', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.stats(q(req.query.repo));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/log', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.log(q(req.query.repo), req.query.limit, req.query.ref);
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json({ commits: out.commits });
    } catch (e) { return next(e); }
  });
  r.get('/git/branches', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.branches(q(req.query.repo));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.post('/git/fetch', express.json(), async (req: Request, res: Response, next: NextFunction) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
      const { repo, remote, confirmed } = req.body ?? {};
      const out = await git.fetch(repo, remote, confirmed, controller.signal);
      if (res.destroyed) return;
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
    finally { res.off('close', cancel); }
  });
  r.get('/git/watch', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.watch(q(req.query.repo), q(req.query.path));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/diff', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.diff(q(req.query.repo), {
        path: q(req.query.path),
        commit: req.query.commit ? q(req.query.commit) : undefined,
        staged: req.query.staged === '1',
        ...(req.query.unstaged === '1' && { unstaged: true }),
        ...(req.query.oldPath !== undefined && { oldPath: q(req.query.oldPath) }),
        ...(req.query.base !== undefined && { base: q(req.query.base) }),
        ...(req.query.head !== undefined && { head: q(req.query.head) }),
        ...(req.query.untracked === '1' && { untracked: true }),
      });
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });
  r.get('/git/commit', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await git.commit(q(req.query.repo), q(req.query.hash));
      if ('error' in out) return res.status(out.status).json({ error: out.error });
      return res.json(out);
    } catch (e) { return next(e); }
  });

  return r;
}
