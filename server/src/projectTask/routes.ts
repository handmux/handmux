import type {ProjectTaskExecutionService} from './taskExecution.js';
import type {ProjectTerminalRuntime,ProjectTerminalSnapshot} from './terminalRuntime.js';
import type { ProjectAgentRuntimeState, ProjectAgentLaunchService } from './agentLaunch.js';
import express from 'express';
import { realpath } from 'node:fs/promises';
import type { NextFunction, Request, Response, Router } from 'express';
import { PublicApiError } from '../apiErrors.js';
import type { ProjectTaskRuntime } from './runtime.js';
import { ProjectTaskError, projectStorageError } from './schema.js';
import type { ReadResourceInbox } from './resourceStatus.js';

function publicAgentRuntime(state: ProjectAgentRuntimeState) {
  const {target, ...rest}=state;
  return {...rest,...(target ? {target:{sessionId:target.sessionId,sessionName:target.sessionName,windowId:target.windowId,paneId:target.paneId}} : {})};
}

function bodyRecord(
  value: unknown,
  code: 'PROJECT_VALIDATION' | 'TASK_VALIDATION' | 'PROJECT_AGENT_VALIDATION' = 'PROJECT_VALIDATION',
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectTaskError(code, 400, 'Request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

function onlyFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
  code: 'PROJECT_VALIDATION' | 'TASK_VALIDATION' | 'PROJECT_AGENT_VALIDATION' = 'PROJECT_VALIDATION',
): void {
  const unexpected = Object.keys(body).find((key) => !allowed.includes(key));
  if (unexpected) {
    throw new ProjectTaskError(code, 400, `${unexpected} cannot be changed here`);
  }
}

function forward(error: unknown, next: NextFunction): void {
  const safe = error instanceof ProjectTaskError ? error : projectStorageError(error);
  if (safe) {
    next(new PublicApiError(safe.status, safe.code, safe.message));
  } else {
    next(error);
  }
}

export function projectTaskRoutes({ runtime, agentLaunch, terminals, execution, readInbox }: {
  runtime: ProjectTaskRuntime;
  agentLaunch?: ProjectAgentLaunchService | null;
  terminals?: ProjectTerminalRuntime | null;
  execution?: ProjectTaskExecutionService;
  readInbox?: ReadResourceInbox;
}): Router {
  const router = express.Router();

  router.get('/project-task/status', (_req: Request, res: Response) => {
    res.json(runtime.status());
  });

  router.get('/projects', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const archived = req.query.archived === 'true';
      res.json(await runtime.requireStore().listProjects({ archived }));
    } catch (error) { forward(error, next); }
  });

  router.post('/projects', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body);
      onlyFields(body, ['name', 'rootPath', 'description', 'reuseExisting']);
      const store = runtime.requireStore();
      let project;
      try { project = await store.createProject({
        name: body.name,
        description: body.description,
        rootPath: body.rootPath,
      });
      } catch (error) {
        if (!(error instanceof ProjectTaskError) || error.code !== 'PROJECT_ROOT_EXISTS' || body.reuseExisting !== true) throw error;
        const canonical = await realpath(body.rootPath as string);
        const existing = (await store.listProjects({archived: false})).find(row => row.rootPath === canonical);
        if (!existing) throw error;
        res.status(200).json(existing); return;
      }
      res.status(201).json(project);
    } catch (error) { forward(error, next); }
  });

  router.get('/projects/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await runtime.requireStore().getProject(req.params.id ?? ''));
    } catch (error) { forward(error, next); }
  });

  router.patch('/projects/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body);
      onlyFields(body, ['name', 'description', 'expectedVersion']);
      res.json(await runtime.requireStore().updateProject(req.params.id ?? '', body));
    } catch (error) { forward(error, next); }
  });

  router.post('/projects/:id/archive', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body);
      onlyFields(body, ['expectedVersion', 'closeSessions']);
      if (body.closeSessions !== undefined && body.closeSessions !== true) {
        throw new ProjectTaskError('PROJECT_VALIDATION', 400, 'closeSessions must be true when provided');
      }
      if (body.closeSessions && (!agentLaunch || !terminals)) {
        throw new ProjectTaskError('PROJECT_AGENT_STOP_UNCONFIRMED', 409, 'Session management is unavailable');
      }
      const id = req.params.id ?? '';
      const input = { expectedVersion: body.expectedVersion, closeSessions: body.closeSessions === true };
      res.json(agentLaunch ? await agentLaunch.archiveProject(id, input, terminals)
        : await runtime.requireStore().archiveProject(id, input));
    } catch (error) { forward(error, next); }
  });

  const terminalService=()=>{if(!terminals)throw new PublicApiError(503,'PROJECT_TERMINAL_UNAVAILABLE','Terminal service is unavailable; restart handmux');return terminals;};
  router.get('/projects/:projectId/resource-status', async (req, res, next) => {
    try {
      const projectId = req.params.projectId;
      const project = await runtime.requireStore().getProject(projectId);
      if (project.archivedAt) throw new ProjectTaskError('PROJECT_NOT_FOUND', 404, 'Project is archived');
      const [agents, terminalStatuses] = await Promise.all([
        agentLaunch?.resourceStatuses(projectId, readInbox, req.query.fresh === '1') ?? {},
        terminals?.resourceStatuses(projectId, readInbox, req.query.fresh === '1') ?? {},
      ]);
      res.json({ agents, terminals: terminalStatuses });
    } catch (error) { forward(error, next); }
  });
  const publicTerminal=(snapshot:ProjectTerminalSnapshot)=>{const {target,...state}=snapshot.runtime;return {terminal:snapshot.terminal,runtime:{...state,...(target?{target:{sessionId:target.sessionId,sessionName:target.sessionName,windowId:target.windowId,paneId:target.paneId}}:{})}};};
  router.get('/projects/:projectId/terminal-candidates', async (req, res, next) => {
    try { res.json(await terminalService().candidates(req.params.projectId)); }
    catch (error) { forward(error, next); }
  });
  router.post('/projects/:projectId/adopt-terminal', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body);
      onlyFields(body, ['paneId', 'sourceToken', 'requestId']);
      res.json(publicTerminal(await terminalService().adopt(req.params.projectId, body)));
    } catch (error) { forward(error, next); }
  });
  router.get('/projects/:projectId/terminals',async(req,res,next)=>{try{res.json((await terminalService().list(req.params.projectId,req.query.fresh==='1')).map(publicTerminal));}catch(error){forward(error,next)}});
  router.post('/projects/:projectId/terminals',async(req,res,next)=>{try{const body=bodyRecord(req.body);onlyFields(body,['name','cwd','cmd','history','requestId']);res.status(201).json(publicTerminal(await terminalService().create(req.params.projectId,body)));}catch(error){forward(error,next)}});
  router.get('/projects/:projectId/terminals/:id', async (req, res, next) => {
    try {
      const selection = await terminalService().readSelection(req.params.projectId, req.params.id, req.query.fresh === '1');
      const snapshot = publicTerminal(selection);
      res.json(req.query.include === 'selection' ? { project: selection.project, ...snapshot } : snapshot);
    } catch (error) { forward(error, next); }
  });
  router.patch('/projects/:projectId/terminals/:id',async(req,res,next)=>{try{const body=bodyRecord(req.body);onlyFields(body,['name','description','expectedVersion']);res.json(await terminalService().rename(req.params.projectId,req.params.id,body));}catch(error){forward(error,next)}});
  router.delete('/projects/:projectId/terminals/:id',async(req,res,next)=>{try{const body=bodyRecord(req.body);onlyFields(body,['expectedVersion']);await terminalService().close(req.params.projectId,req.params.id,body);res.json({closed:true});}catch(error){forward(error,next)}});


  router.get('/projects/:projectId/agent-candidates', async (req,res,next) => {
    try {
      if (!agentLaunch) throw new PublicApiError(503,'PROJECT_AGENT_RUNTIME_UNAVAILABLE','Agent runtime is unavailable');
      res.json(await agentLaunch.candidates(req.params.projectId ?? ''));
    } catch(error) { forward(error,next); }
  });
  router.post('/projects/:projectId/adopt-agent', async (req,res,next) => {
    try {
      if (!agentLaunch) throw new PublicApiError(503,'PROJECT_AGENT_RUNTIME_UNAVAILABLE','Agent runtime is unavailable');
      const body=bodyRecord(req.body,'PROJECT_AGENT_VALIDATION');
      onlyFields(body,['paneId','runId','requestId','sourceToken'],'PROJECT_AGENT_VALIDATION');
      res.json(await agentLaunch.adopt(req.params.projectId ?? '',body));
    } catch(error) { forward(error,next); }
  });

  router.get('/projects/:projectId/agents', async (req, res, next) => {
    try { res.json(await runtime.requireStore().listProjectAgents(req.params.projectId)); }
    catch (error) { forward(error, next); }
  });
  router.post('/projects/:projectId/agents', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      if (body.history !== undefined) {
        onlyFields(body, ['name', 'agentId', 'responsibilities', 'history', 'requestId'], 'PROJECT_AGENT_VALIDATION');
        if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable');
        res.status(201).json(await agentLaunch.createFromHistory(req.params.projectId, body));
        return;
      }
      onlyFields(body, ['name', 'agentId', 'responsibilities'], 'PROJECT_AGENT_VALIDATION');
      res.status(201).json(await runtime.requireStore().createProjectAgent(req.params.projectId, body));
    } catch (error) { forward(error, next); }
  });
  router.get('/projects/:projectId/agents/:id', async (req, res, next) => {
    try { res.json(await runtime.requireStore().getProjectAgent(req.params.projectId, req.params.id)); }
    catch (error) { forward(error, next); }
  });
  router.delete('/projects/:projectId/agents/:id', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      onlyFields(body, ['expectedVersion','configOnly'], 'PROJECT_AGENT_VALIDATION');
      if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable; retry after restarting handmux');
      await agentLaunch.remove(req.params.projectId, req.params.id, body);
      res.json({deleted: true});
    } catch (error) { forward(error, next); }
  });
  router.patch('/projects/:projectId/agents/:id', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      onlyFields(body, ['name', 'agentId', 'responsibilities', 'expectedVersion'], 'PROJECT_AGENT_VALIDATION');
      res.json(await runtime.requireStore().updateProjectAgent(req.params.projectId, req.params.id, body));
    } catch (error) { forward(error, next); }
  });

  router.get('/projects/:projectId/agents/:id/runtime', async (req, res, next) => {
    try {
      if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable; retry after restarting handmux');
      const { project, role, runtime } = await agentLaunch.readSelection(req.params.projectId, req.params.id, req.query.fresh === '1');
      const state = publicAgentRuntime(runtime);
      res.json(req.query.include === 'selection' ? { project, role, runtime: state } : state);
    } catch (error) { forward(error, next); }
  });
  router.post('/projects/:projectId/agents/:id/stop', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      onlyFields(body, ['expectedVersion', 'expectedOperationId', 'expectedRunId'], 'PROJECT_AGENT_VALIDATION');
      if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable; retry after restarting handmux');
      res.json(publicAgentRuntime(await agentLaunch.stop(req.params.projectId, req.params.id, body, readInbox)));
    } catch (error) { forward(error, next); }
  });
  router.post('/projects/:projectId/agents/:id/restart', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      onlyFields(body, ['expectedVersion', 'expectedOperationId', 'expectedRunId', 'requestId'], 'PROJECT_AGENT_VALIDATION');
      if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable; retry after restarting handmux');
      res.json(publicAgentRuntime(await agentLaunch.restart(req.params.projectId, req.params.id, body, readInbox)));
    } catch (error) { forward(error, next); }
  });
  router.post('/projects/:projectId/agents/:id/start', async (req, res, next) => {
    try {
      const body = bodyRecord(req.body, 'PROJECT_AGENT_VALIDATION');
      onlyFields(body, ['expectedVersion', 'requestId', 'mode', 'expectedOperationId'], 'PROJECT_AGENT_VALIDATION');
      if (!agentLaunch) throw new PublicApiError(503, 'PROJECT_AGENT_RUNTIME_UNAVAILABLE', 'Agent runtime is unavailable; retry after restarting handmux');
      res.json(publicAgentRuntime(await agentLaunch.start(req.params.projectId, req.params.id, body)));
    } catch (error) { forward(error, next); }
  });

  router.get('/projects/:projectId/tasks', async (req,res,next) => {
    try {await execution?.refresh(req.params.projectId);res.json(await runtime.requireStore().listProjectTasks(req.params.projectId));} catch (error) {forward(error,next);}
  });
  router.post('/projects/:projectId/tasks', async (req,res,next) => {
    try {const body=bodyRecord(req.body,'TASK_VALIDATION');
      onlyFields(body,['description','title','type','assigneeRoleId'],'TASK_VALIDATION');
      res.status(201).json(await runtime.requireStore().createProjectTask(req.params.projectId,body));
    } catch (error) {forward(error,next);}
  });
  router.get('/projects/:projectId/tasks/:taskId', async (req,res,next) => {
    try {await execution?.refresh(req.params.projectId);res.json(await runtime.requireStore().getProjectTask(req.params.projectId,req.params.taskId));} catch (error) {forward(error,next);}
  });
  router.patch('/projects/:projectId/tasks/:taskId', async (req,res,next) => {
    try {const body=bodyRecord(req.body,'TASK_VALIDATION');
      onlyFields(body,['description','title','type','assigneeRoleId','progressNote','expectedVersion'],'TASK_VALIDATION');
      res.json(await runtime.requireStore().updateProjectTask(req.params.projectId,req.params.taskId,body));
    } catch (error) {forward(error,next);}
  });
  router.delete('/projects/:projectId/tasks/:taskId', async (req,res,next) => {
    try {const body=bodyRecord(req.body,'TASK_VALIDATION'); onlyFields(body,['expectedVersion'],'TASK_VALIDATION');
      if(execution)body.expectedVersion=(await execution.cancelPending(req.params.projectId,req.params.taskId,body.expectedVersion)).version;
      await runtime.requireStore().deleteProjectTask(req.params.projectId,req.params.taskId,body);res.json({deleted:true});
    } catch (error) {forward(error,next);}
  });
  router.post('/projects/:projectId/tasks/:taskId/actions', async (req,res,next) => {
    try {const body=bodyRecord(req.body,'TASK_VALIDATION'); onlyFields(body,['action','expectedVersion','result','reason','requestId'],'TASK_VALIDATION');
      if((body.action==='start' || body.action==='continue') && execution){res.json(await execution[body.action](req.params.projectId,req.params.taskId,body));return;}
      if(body.action==='archive' && execution)body.expectedVersion=(await execution.cancelPending(req.params.projectId,req.params.taskId,body.expectedVersion)).version;
      if((body.action==='submit' || body.action==='complete') && execution){res.json(await execution.reviewAction(req.params.projectId,req.params.taskId,body));return;}
      res.json(await runtime.requireStore().applyProjectTaskAction(req.params.projectId,req.params.taskId,body));
    } catch (error) {forward(error,next);}
  });

  router.get('/tasks', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await runtime.requireStore().listTasks({
        projectId: req.query.projectId,
        bucket: req.query.bucket,
      }));
    } catch (error) { forward(error, next); }
  });

  router.post('/tasks', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body, 'TASK_VALIDATION');
      onlyFields(body, [
        'projectId', 'title', 'objective', 'acceptanceCriteria', 'scope', 'constraints',
        'references', 'status', 'priority',
      ], 'TASK_VALIDATION');
      res.status(201).json(await runtime.requireStore().createTask(body));
    } catch (error) { forward(error, next); }
  });

  router.get('/tasks/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await runtime.requireStore().getTask(req.params.id ?? ''));
    } catch (error) { forward(error, next); }
  });

  router.patch('/tasks/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body, 'TASK_VALIDATION');
      onlyFields(body, [
        'title', 'objective', 'acceptanceCriteria', 'scope', 'constraints', 'references',
        'priority', 'expectedVersion',
      ], 'TASK_VALIDATION');
      res.json(await runtime.requireStore().updateTask(req.params.id ?? '', body));
    } catch (error) { forward(error, next); }
  });

  const taskCommand = (
    command: 'promoteTask' | 'cancelTask' | 'archiveTask',
  ) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = bodyRecord(req.body, 'TASK_VALIDATION');
      onlyFields(body, ['expectedVersion'], 'TASK_VALIDATION');
      res.json(await runtime.requireStore()[command](req.params.id ?? '', {
        expectedVersion: body.expectedVersion,
      }));
    } catch (error) { forward(error, next); }
  };

  router.post('/tasks/:id/promote', taskCommand('promoteTask'));
  router.post('/tasks/:id/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = bodyRecord(req.body, 'TASK_VALIDATION');
      onlyFields(body, ['status', 'expectedVersion'], 'TASK_VALIDATION');
      res.json(await runtime.requireStore().setTaskStatus(req.params.id ?? '', {
        status: body.status,
        expectedVersion: body.expectedVersion,
      }));
    } catch (error) { forward(error, next); }
  });
  router.post('/tasks/:id/cancel', taskCommand('cancelTask'));
  router.post('/tasks/:id/archive', taskCommand('archiveTask'));

  router.get('/tasks/:id/events', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await runtime.requireStore().listTaskEvents(req.params.id ?? ''));
    } catch (error) { forward(error, next); }
  });

  return router;
}
