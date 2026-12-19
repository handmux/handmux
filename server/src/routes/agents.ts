import { isSessionId } from '../tmux/commands.js';
import { invalidHistory, type HistoryService } from '../agent-runtime/agentHistory.js';
import type { ProjectTaskRuntime } from '../projectTask/runtime.js';
import type { RealPathResult } from '../docs.js';
import { ScheduledError } from '../agent-runtime/scheduledMessages.js';
import express from 'express';
import { isTerminalPaneId } from '../terminalBackends.js';
import { ConversationContractError } from '../agent-runtime/conversation.js';
import { ConversationActivationError } from '../agent-runtime/conversationActivation.js';
import { ConversationControlError } from '../agent-runtime/conversationControls.js';
import { ConversationRestartError } from '../agent-runtime/conversationRestart.js';
import {
  ConversationLiveHub,
  ConversationLiveHubError,
} from '../agent-runtime/conversationLiveHub.js';
import { InteractionContractError } from '../agent-runtime/interaction.js';
import {
  InteractionLiveHub,
  InteractionLiveHubError,
} from '../agent-runtime/interactionLiveHub.js';
import type { AgentRuntime } from '../agent-runtime/runtime.js';
import { AgentResourceError } from '../agent-runtime/resources.js';
import { SessionControlContractError } from '../agent-runtime/sessionControl.js';
import type { AgentRunRef, AgentSessionRef } from '../agent-runtime/run.js';
import type {
  ConversationPageRequest,
  ConversationRevertRequest,
  ConversationSendRequest,
} from '../agent-runtime/conversationTypes.js';
import type { InteractionResponse } from '../agent-runtime/interactionTypes.js';

type AgentFacadeRuntime = Pick<
  AgentRuntime,
  'capabilities' | 'health' | 'activeRuns' | 'inbox' | 'conversation' | 'interaction'
  | 'conversationActivation' | 'conversationControls' | 'sessionControl' | 'subscriptionUsage'
  | 'conversationRestart' | 'resources' | 'runs'
> & Partial<Pick<AgentRuntime, 'scheduledMessages' | 'scheduledScope' | 'scheduledTarget' | 'interactionLive'>>;

const RESOURCE_ID_RE = /^[a-zA-Z0-9_-]{16,256}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function notificationIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256
    || value.some((item) => !text(item, 256))) return null;
  return value as string[];
}

function session(value: unknown): AgentSessionRef | null {
  const item = record(value);
  return item && text(item.agentId, 64) && text(item.sessionId, 1024)
    ? { agentId: item.agentId, sessionId: item.sessionId } : null;
}

function run(value: unknown): AgentRunRef | null {
  const item = record(value);
  if (!item || !text(item.agentId, 64) || !text(item.paneId, 256) || !text(item.runId, 256)
    || (item.sessionId !== undefined && !text(item.sessionId, 1024))) return null;
  return {
    agentId: item.agentId,
    paneId: item.paneId,
    runId: item.runId,
    ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId as string }),
  };
}

// Auth is applied by the parent /api router. This is Handmux's own app facade, not a public Connector
// protocol: it exposes normalized Core objects and never socket paths, credentials, native payloads, or wire.
export function agentRoutes({ runtime, agentHistory, projectTask, docs, home }: {
  runtime: AgentFacadeRuntime;
  agentHistory?: HistoryService | undefined;
  projectTask?: ProjectTaskRuntime | null | undefined;
  docs?: { resolveCwd(cwd: unknown): Promise<RealPathResult> };
  home?: string;
}): express.Router {
  const router = express.Router();
  let conversationLive: ConversationLiveHub | undefined;
  let interactionLive: InteractionLiveHub | undefined;

  router.get('/agents/capabilities', (_req, res) => res.json({
    adapters: runtime.capabilities().map(adapter => agentHistory?.supports(adapter.id)
      ? {...adapter, capabilities: {...adapter.capabilities, sessionHistory: true}} : adapter),
    health: runtime.health(),
    runs: runtime.activeRuns(),
  }));

  if (agentHistory && docs) router.post('/agents/history', async (req, res, next) => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    res.once('close', cancel);
    try {
      const body = record(req.body);
      if (!body || !text(body.agentId, 64) || !agentHistory.supports(body.agentId)
        || (body.backend !== undefined && body.backend !== 'tmux' && body.backend !== 'rex')) return invalidHistory();
      const {tmuxSession} = body;
      if (tmuxSession !== undefined && (!isSessionId(tmuxSession) || body.backend === 'rex' || body.projectId !== undefined)) return invalidHistory();
      const target = tmuxSession ? {tmuxSession} : body.backend === 'rex' ? 'rex' : 'tmux';
      let cwd = body.cwd;
      if (body.projectId !== undefined) {
        if (!text(body.projectId, 128) || !projectTask || cwd !== undefined || body.backend === 'rex') return invalidHistory();
        const project = await projectTask.requireStore().getProject(body.projectId);
        if (project.archivedAt) return invalidHistory();
        cwd = project.rootPath;
      }
      const dir = await docs.resolveCwd(cwd === '' ? home : cwd);
      if ('error' in dir) return invalidHistory();
      const sessions = await agentHistory.list(body.agentId, dir.real, abort.signal, target);
      res.set('Cache-Control','no-store').json({sessions});
    } catch (error) { next(error); }
    finally { res.off('close', cancel); }
  });

  router.get('/agents/inbox', (_req, res) => res.json(runtime.inbox.read()));

  router.get('/agents/usage', async (req, res, next) => {
    if (!runtime.subscriptionUsage) {
      return res.status(503).json({ error: 'subscription usage unsupported', code: 'unsupported' });
    }
    const refresh = req.query.refresh;
    if (refresh !== undefined && refresh !== 'true' && refresh !== 'false') {
      return res.status(400).json({ error: 'invalid subscription usage refresh' });
    }
    const target = req.query.target;
    if (target !== undefined && (typeof target !== 'string' || refresh !== 'true'
      || !/^[a-z][a-z0-9._-]{0,127}$/.test(target))) {
      return res.status(400).json({ error: 'invalid subscription usage target' });
    }
    try {
      return res.json({ agents: await runtime.subscriptionUsage.snapshots({
        refresh: refresh === 'true',
        ...(target === undefined ? {} : { targetAgentId: target }),
      }) });
    }
    catch (error) {
      if (error instanceof RangeError && target !== undefined) {
        return res.status(400).json({ error: 'invalid subscription usage target' });
      }
      return next(error);
    }
  });

  router.get('/agents/session-control/model', async (req, res, next) => {
    try {
      if (!runtime.sessionControl) {
        return res.status(503).json({ error: 'session control unsupported', code: 'unsupported' });
      }
      const ref = run(req.query);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      const refresh = req.query.refresh;
      if (refresh !== undefined && refresh !== 'true' && refresh !== 'false') {
        return res.status(400).json({ error: 'invalid session control refresh' });
      }
      const catalog = req.query.catalog;
      if (catalog !== undefined && catalog !== 'true' && catalog !== 'false') {
        return res.status(400).json({ error: 'invalid session control catalog' });
      }
      const control = await runtime.sessionControl.readModelControl(lease, {
        refresh: refresh === 'true',
        // Legacy clients omit catalog and never request it on picker open.
        ...(refresh !== 'true' && catalog !== 'false' ? { catalog: true } : {}),
      });
      return res.json({ control });
    } catch (error) {
      if (error instanceof SessionControlContractError && error.code === 'unsupported') {
        return res.status(409).json({ error: 'session control unsupported', code: 'unsupported' });
      }
      return next(error);
    }
  });

  router.patch('/agents/session-control/model', async (req, res, next) => {
    try {
      if (!runtime.sessionControl) {
        return res.status(503).json({ error: 'session control unsupported', code: 'unsupported' });
      }
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      const patch = record(req.body?.patch);
      if (!ref || !lease || !patch) return res.status(ref && patch ? 409 : 400).json({
        error: ref && patch ? 'stale agent run' : 'invalid session control update',
      });
      return res.json({
        control: await runtime.sessionControl.updateModelControl(lease, patch),
      });
    } catch (error) {
      if (error instanceof SessionControlContractError) {
        if (error.code === 'invalid_request') {
          return res.status(400).json({ error: 'invalid session control update' });
        }
        if (error.code === 'unsupported') {
          return res.status(409).json({ error: 'session control unsupported', code: 'unsupported' });
        }
      }
      return next(error);
    }
  });

  router.post('/agents/inbox/notifications/read', async (req, res, next) => {
    const ids = notificationIds(req.body?.notificationIds);
    if (!ids) return res.status(400).json({ error: 'invalid terminal notification ids' });
    try { return res.json(await runtime.inbox.markTerminalRead(ids)); }
    catch (error) { return next(error); }
  });

  const controlRun = (value: unknown) => {
    const ref = run(value);
    return { ref, lease: ref ? runtime.runs.resolve(ref) : null };
  };
  const controlError = (error: unknown, res: express.Response): boolean => {
    if (!(error instanceof ConversationControlError)) return false;
    const status = error.code === 'invalid_request' ? 400
      : error.code === 'unsupported' ? 409 : 502;
    res.status(status).json({ error: error.message, code: error.code });
    return true;
  };

  const activationError = (error: unknown, res: express.Response): boolean => {
    if (!(error instanceof ConversationActivationError)) return false;
    const status = error.code === 'unsupported' ? 409
      : error.code === 'in_progress' ? 409
        : error.code === 'contract_violation' ? 502 : 503;
    res.status(status).json({
      error: error.message,
      code: error.code,
      ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    });
    return true;
  };

  const conversationRestartError = (error: unknown, res: express.Response): boolean => {
    if (!(error instanceof ConversationRestartError)) return false;
    const status = error.code === 'unavailable' ? 503 : 409;
    res.status(status).json({
      error: error.message,
      code: error.code,
      ...(error.recovery === undefined ? {} : { recovery: error.recovery }),
    });
    return true;
  };

  router.get('/agents/conversation-restart-availability', async (req, res, next) => {
    try {
      const ref = run(req.query);
      if (!ref || !text(ref.sessionId, 1024)) {
        return res.status(400).json({ error: 'invalid agent run' });
      }
      const lease = runtime.runs.resolve(ref);
      if (!lease) return res.status(409).json({ error: 'stale agent run', code: 'stale_run' });
      const canRestart = await runtime.conversationRestart?.available(lease) === true;
      // A late read cannot authorize a replacement run. Recovery remains a separate pane-only query.
      return res.json({ canRestart: canRestart && runtime.runs.resolve(ref) === lease });
    } catch (error) { return next(error); }
  });

  router.post('/agents/conversation-restart', async (req, res, next) => {
    try {
      if (!runtime.conversationRestart) {
        return res.status(409).json({ error: 'conversation restart unsupported', code: 'unsupported' });
      }
      const ref = run(req.body?.run);
      if (!ref || !text(ref.sessionId, 1024)) {
        return res.status(400).json({ error: 'invalid agent run' });
      }
      const lease = runtime.runs.resolve(ref);
      if (!lease) return res.status(409).json({ error: 'stale agent run', code: 'stale_run' });
      // The user has confirmed the restart. Keep the bounded server-side operation alive if the browser
      // navigates away or loses its connection; only the service's own hard timeout aborts its controller.
      const receipt = await runtime.conversationRestart.restart(lease);
      return res.json({ receipt });
    } catch (error) {
      if (conversationRestartError(error, res)) return;
      return next(error);
    }
  });

  router.get('/agents/conversation-restart-recovery', async (req, res, next) => {
    try {
      if (!runtime.conversationRestart) {
        return res.status(409).json({ error: 'conversation restart unsupported', code: 'unsupported' });
      }
      const paneId = typeof req.query.paneId === 'string' ? req.query.paneId : '';
      if (!isTerminalPaneId(paneId)) {
        return res.status(400).json({ error: 'invalid conversation recovery pane' });
      }
      return res.json({ receipt: await runtime.conversationRestart.recovery(paneId) });
    } catch (error) {
      if (conversationRestartError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-restart-recovery', async (req, res, next) => {
    try {
      if (!runtime.conversationRestart) {
        return res.status(409).json({ error: 'conversation restart unsupported', code: 'unsupported' });
      }
      const paneId = typeof req.body?.paneId === 'string' ? req.body.paneId : '';
      const operationId = typeof req.body?.operationId === 'string' ? req.body.operationId : '';
      if (!isTerminalPaneId(paneId) || !/^[0-9a-f]{64}$/.test(operationId)) {
        return res.status(400).json({ error: 'invalid conversation recovery request' });
      }
      const receipt = await runtime.conversationRestart.recover(paneId, operationId);
      return res.json({ receipt });
    } catch (error) {
      if (conversationRestartError(error, res)) return;
      return next(error);
    }
  });

  router.get('/agents/conversation-activation', async (req, res, next) => {
    try {
      if (!runtime.conversationActivation) {
        return res.status(409).json({ error: 'conversation activation unsupported', code: 'unsupported' });
      }
      const { ref, lease } = controlRun(req.query);
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
        ...(ref ? { code: 'stale_run' } : {}),
      });
      return res.json({ descriptor: await runtime.conversationActivation.describe(lease) });
    } catch (error) {
      if (activationError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-activation', async (req, res, next) => {
    try {
      if (!runtime.conversationActivation) {
        return res.status(409).json({ error: 'conversation activation unsupported', code: 'unsupported' });
      }
      const { ref, lease } = controlRun(req.body?.run);
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
        ...(ref ? { code: 'stale_run' } : {}),
      });
      // The user already confirmed a destructive process replacement. Once accepted, C-c → managed
      // resume is one bounded server operation: a mobile navigation or dropped HTTP connection must not
      // strand the pane at the intermediate shell. AgentConversationActivationService still owns its
      // hard timeout and the controller revalidates the process before every irreversible step.
      const result = await runtime.conversationActivation.activate(lease);
      return res.status(202).json({
        accepted: true,
        ...(result?.recovery === undefined ? {} : { recovery: result.recovery }),
      });
    } catch (error) {
      if (activationError(error, res)) return;
      return next(error);
    }
  });

  router.get('/agents/conversation-activation-recovery', async (req, res, next) => {
    try {
      if (!runtime.conversationActivation) {
        return res.status(409).json({ error: 'conversation recovery unsupported', code: 'unsupported' });
      }
      const paneId = typeof req.query.paneId === 'string' ? req.query.paneId : '';
      if (!isTerminalPaneId(paneId)) {
        return res.status(400).json({ error: 'invalid conversation recovery pane' });
      }
      return res.json({ receipt: await runtime.conversationActivation.recovery(paneId) });
    } catch (error) {
      if (activationError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-activation-recovery', async (req, res, next) => {
    try {
      if (!runtime.conversationActivation) {
        return res.status(409).json({ error: 'conversation recovery unsupported', code: 'unsupported' });
      }
      const paneId = typeof req.body?.paneId === 'string' ? req.body.paneId : '';
      const operationId = typeof req.body?.operationId === 'string' ? req.body.operationId : '';
      if (!isTerminalPaneId(paneId) || !/^[0-9a-f]{64}$/.test(operationId)) {
        return res.status(400).json({ error: 'invalid conversation recovery request' });
      }
      const result = await runtime.conversationActivation.recover(paneId, operationId);
      return res.status(202).json({
        accepted: true,
        ...(result?.recovery === undefined ? {} : { recovery: result.recovery }),
      });
    } catch (error) {
      if (activationError(error, res)) return;
      return next(error);
    }
  });

  router.get('/agents/conversation-controls', async (req, res, next) => {
    try {
      if (!runtime.conversationControls && !runtime.conversation) {
        return res.status(409).json({ error: 'conversation controls unsupported', code: 'unsupported' });
      }
      const { ref, lease } = controlRun(req.query);
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      let controls = {};
      if (runtime.conversationControls) {
        try { controls = await runtime.conversationControls.read(lease); }
        catch (error) {
          // Queue is a public Conversation capability. An Agent without optional Goal/Plan/Context
          // controls must still reach the shared Queue snapshot; every other control failure remains fatal.
          if (!(runtime.conversation && error instanceof ConversationControlError
            && error.code === 'unsupported')) throw error;
        }
      }
      const queue = runtime.conversation ? await runtime.conversation.queueSnapshot(lease) : undefined;
      // The page and dispatcher consume the same Runtime activity snapshot.
      return res.json({ controls: { ...controls,
        ...(queue ? { activity: queue.activity, queue, submissions: queue.submissions } : {}) } });
    } catch (error) {
      if (controlError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-queue/action', async (req, res, next) => {
    try {
      if (!runtime.conversation) throw new ConversationControlError(
        'Conversation queue unsupported', 'unsupported',
      );
      const { ref, lease } = controlRun(req.body?.run);
      const request = record(req.body?.request);
      if (!ref || !lease || !request) return res.status(ref && request ? 409 : 400).json({
        error: ref && request ? 'stale agent run' : 'invalid conversation queue action',
      });
      return res.json(await runtime.conversation.queueAction(lease, request));
    } catch (error) {
      if (controlError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-goal/action', async (req, res, next) => {
    try {
      if (!runtime.conversationControls) throw new ConversationControlError(
        'Conversation goal unsupported', 'unsupported',
      );
      const { ref, lease } = controlRun(req.body?.run);
      const request = record(req.body?.request);
      if (!ref || !lease || !request) return res.status(ref && request ? 409 : 400).json({
        error: ref && request ? 'stale agent run' : 'invalid conversation goal action',
      });
      return res.json({ goal: await runtime.conversationControls.goalAction(lease, request) });
    } catch (error) {
      if (controlError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-permission/action', async (req, res, next) => {
    try {
      if (!runtime.conversationControls) throw new ConversationControlError(
        'Conversation permission unsupported', 'unsupported',
      );
      const { ref, lease } = controlRun(req.body?.run);
      const request = record(req.body?.request);
      if (!ref || !lease || !request) return res.status(ref && request ? 409 : 400).json({
        error: ref && request ? 'stale agent run' : 'invalid conversation permission action',
      });
      return res.json({ permission: await runtime.conversationControls.permissionAction(lease, request) });
    } catch (error) {
      if (controlError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/conversation-command', async (req, res, next) => {
    try {
      if (!runtime.conversationControls) throw new ConversationControlError(
        'Conversation command unsupported', 'unsupported',
      );
      const { ref, lease } = controlRun(req.body?.run);
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      await runtime.conversationControls.command(lease, req.body?.command);
      return res.json({ ok: true });
    } catch (error) {
      if (controlError(error, res)) return;
      return next(error);
    }
  });

  router.post('/agents/scheduled-messages', async (req, res, next) => {
    try {
      if (!runtime.scheduledMessages || !runtime.scheduledTarget) return res.status(409).json({ error: 'Scheduled messages are unavailable', code: 'unsupported' });
      const ref = run(req.body?.run);
      const service = runtime.scheduledMessages;
      const body = record(req.body) ?? {};
      if (body.action === 'preview') return res.json(service.preview(body.request, typeof body.timeZone === 'string' ? body.timeZone : undefined));
      if (!text(body.tmuxSession, 256) || !text(body.paneId, 256)) throw new ScheduledError('Choose a tmux session and pane');
      const scope = { tmuxSession: body.tmuxSession, paneId: body.paneId };
      if (body.action === 'snapshot') return res.json(service.snapshot(scope));
      const target = body.action === 'create' && ref ? await runtime.scheduledTarget(ref) : null;
      if (body.action === 'create' && (!target || target.tmuxSession !== scope.tmuxSession || target.paneId !== scope.paneId))
        throw new ScheduledError('Choose the current pane and Agent session', 'conflict');
      switch (body.action) {
        case 'create': return res.json(service.create(target as Awaited<ReturnType<NonNullable<typeof runtime.scheduledTarget>>>, body.request));
        case 'trigger':
        case 'terminate':
        case 'update':
        case 'delete':
        case 'exception': {
          if (!text(body.id, 256) || !Number.isSafeInteger(body.revision)) throw new ScheduledError('Invalid scheduled message revision');
          if (body.action === 'terminate') return res.json(service.terminate(scope, body.id, body.revision as number));
          if (body.action === 'trigger') return res.json(await service.trigger(scope, body.id, body.revision as number));
          if (body.action === 'update') return res.json(service.update(scope, body.id, body.revision as number, body.request));
          if (body.action === 'delete') return res.json(service.remove(scope, body.id, body.revision as number));
          return res.json(service.resolveException(scope, body.id, body.revision as number, body.request));
        }
        default: throw new ScheduledError('Invalid scheduled message action');
      }
    } catch (error) {
      if (error instanceof ScheduledError) return res.status(error.code === 'invalid_request' ? 400 : error.code === 'not_found' ? 404 : 409).json({ error: error.message, code: error.code });
      return next(error);
    }
  });

  router.post('/agents/conversation/discover', async (req, res, next) => {
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      const ref = run(req.body?.target);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (ref && !lease) return res.status(409).json({ error: 'stale agent run' });
      const target = lease?.ref ?? session(req.body?.target);
      if (!target) return res.status(400).json({ error: 'invalid agent target' });
      return res.json({ descriptor: await runtime.conversation.discover(target) });
    } catch (error) { return next(error); }
  });

  router.post('/agents/conversation/page', async (req, res, next) => {
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (ref && !lease) return res.status(409).json({ error: 'stale agent run' });
      const target = lease?.ref ?? session(req.body?.session);
      const request = record(req.body?.request);
      if (!target || !request) return res.status(400).json({ error: 'invalid conversation page request' });
      return res.json(await runtime.conversation.readPage(
        target,
        request as unknown as ConversationPageRequest,
      ));
    } catch (error) {
      if (error instanceof ConversationContractError) {
        if (error.code === 'invalid_request') {
          return res.status(400).json({ error: 'invalid conversation page request' });
        }
        // Page cursors and view epochs are intentionally process-local. A Server restart or a concurrent
        // history change is a recoverable rebase signal for the client, not an internal error/log storm.
        if (error.code === 'page_stale') {
          return res.status(409).json({ error: 'conversation page stale' });
        }
        if (error.code === 'session_unavailable') {
          res.set('Retry-After', '1');
          return res.status(503).json({
            error: 'conversation session unavailable',
            code: 'conversation_session_unavailable',
          });
        }
      }
      return next(error);
    }
  });

  router.get('/agents/conversation/resource', async (req, res, next) => {
    const owner = session(req.query);
    const resourceId = typeof req.query.resourceId === 'string' ? req.query.resourceId : '';
    if (!owner || !RESOURCE_ID_RE.test(resourceId)) {
      return res.status(400).json({ error: 'invalid conversation resource request' });
    }
    try {
      const content = await runtime.resources.read(owner, resourceId);
      // Owner mismatch, expiry, revocation, and an unknown opaque ID are deliberately indistinguishable.
      if (!content) return res.status(404).json({ error: 'conversation resource unavailable' });
      res.set({
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(content.size),
      });
      res.attachment(content.name ?? 'agent-resource');
      res.type(content.mediaType);
      return res.status(200).send(Buffer.from(content.data));
    } catch (error) {
      if (error instanceof AgentResourceError && error.code === 'resource-changed') {
        return res.status(404).json({ error: 'conversation resource unavailable' });
      }
      return next(error);
    }
  });

  router.post('/agents/conversation/send', async (req, res, next) => {
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      const request = record(req.body?.request);
      if (!ref || !lease || !request) return res.status(ref && request ? 409 : 400).json({
        error: ref && request ? 'stale agent run' : 'invalid conversation send request',
      });
      return res.json(await runtime.conversation.send(
        lease,
        request as unknown as ConversationSendRequest,
      ));
    } catch (error) { return next(error); }
  });

  router.post('/agents/conversation/submission/query', (req, res, next) => {
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      const submissionId = req.body?.submissionId;
      const actionId = req.body?.actionId;
      if (!ref || !lease || !text(submissionId, 256)
        || (actionId !== undefined && !text(actionId, 256))) {
        return res.status(ref && submissionId ? 409 : 400).json({
          error: ref && submissionId ? 'stale agent run' : 'invalid conversation submission query',
        });
      }
      return res.json(runtime.conversation.querySubmission(lease, submissionId, actionId));
    } catch (error) { return next(error); }
  });

  router.post('/agents/conversation/interrupt', async (req, res, next) => {
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      return res.json(await runtime.conversation.interrupt(lease));
    } catch (error) { return next(error); }
  });

  router.post('/agents/conversation/revert', async (req, res, next) => {
    try {
      const ref = run(req.body?.run);
      const request = record(req.body?.request);
      if (!ref?.sessionId || !request) return res.status(400).json({ error: 'invalid conversation revert request' });
      const lease = runtime.runs.resolve(ref);
      if (!lease) return res.json({ status: 'rejected', reason: 'stale_run' });
      if (!runtime.conversation) return res.json({ status: 'rejected', reason: 'unsupported' });
      return res.json(await runtime.conversation.revert(lease, request as unknown as ConversationRevertRequest));
    } catch (error) { return next(error); }
  });

  router.get('/agents/conversation/live', async (req, res, next) => {
    let subscription: Awaited<ReturnType<ConversationLiveHub['subscribe']>> | undefined;
    let unsubscribeSchedule: (() => void) | undefined;
    let unsubscribeModel: (() => void) | undefined;
    let keepalive: NodeJS.Timeout | undefined;
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      if (keepalive) clearInterval(keepalive);
      unsubscribeSchedule?.();
      unsubscribeModel?.();
      subscription?.close();
    };
    req.once('aborted', close);
    res.once('close', close);
    try {
      if (!runtime.conversation) return res.status(409).json({ error: 'conversation unsupported' });
      conversationLive ??= new ConversationLiveHub({ conversation: runtime.conversation });
      const ref = run(req.query);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      const expectedViewId = typeof req.query.expectedViewId === 'string'
        ? req.query.expectedViewId : undefined;
      if (expectedViewId !== undefined && !text(expectedViewId, 1024)) {
        return res.status(400).json({ error: 'invalid conversation view' });
      }
      subscription = await conversationLive.subscribe(lease, {
        ...(expectedViewId === undefined ? {} : { expectedViewId }),
      });
      if (closed) {
        subscription.close();
        return;
      }
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      const scheduleChanges = req.query.scheduleChanges === '1' && runtime.scheduledMessages
        ? runtime.scheduledScope?.(lease) : undefined;
      let revision = 0;
      if (scheduleChanges && runtime.scheduledMessages && !lease.signal.aborted) {
        const unsubscribe = runtime.scheduledMessages.subscribe(scheduleChanges, () => {
          if (!closed && !lease.signal.aborted) res.write(`data: ${JSON.stringify({ type: 'scheduled.changed', revision: ++revision })}\n\n`);
        });
        lease.signal.addEventListener('abort', unsubscribe, { once: true });
        unsubscribeSchedule = () => {
          lease.signal.removeEventListener('abort', unsubscribe);
          unsubscribe();
        };
      }
      res.write(`data: ${JSON.stringify({ type: 'ready', checkpoint: subscription.checkpoint,
        ...(unsubscribeSchedule ? { scheduleChanges } : {}) })}\n\n`);
      if (req.query.modelChanges === '1') {
        const notify = (): void => {
          if (!closed && !lease.signal.aborted) res.write('data: {"type":"model.changed"}\n\n');
        };
        unsubscribeModel = runtime.sessionControl?.subscribeModelChanges(lease, notify);
        // Cover changes between the initial read and subscription, including reconnects.
        if (unsubscribeModel) notify();
      }
      keepalive = setInterval(() => {
        if (closed) return;
        if (unsubscribeSchedule) res.write(`data: ${JSON.stringify({ type: 'scheduled.checkpoint', revision })}\n\n`);
        else res.write(`: keepalive ${Date.now()}\n\n`);
      }, 20_000);
      keepalive.unref?.();
      for await (const event of subscription) {
        if (closed) break;
        const writable = res.write(`data: ${JSON.stringify({ type: 'event', event })}\n\n`);
        if (!writable) {
          await new Promise<void>((resolve) => {
            const done = (): void => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.once('drain', done);
            res.once('close', done);
          });
        }
      }
      close();
      return res.end();
    } catch (error) {
      close();
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: 'conversation live stream unavailable' })}\n\n`);
        return res.end();
      }
      if (error instanceof ConversationLiveHubError || error instanceof ConversationContractError) {
        return res.status(409).json({ error: 'conversation live stream unavailable' });
      }
      return next(error);
    }
  });

  router.post('/agents/interaction/respond', async (req, res, next) => {
    try {
      if (!runtime.interaction) return res.status(409).json({ error: 'interaction unsupported' });
      const ref = run(req.body?.run);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      const request = record(req.body?.request);
      if (!ref || !lease || !request) return res.status(ref && request ? 409 : 400).json({
        error: ref && request ? 'stale agent run' : 'invalid interaction response',
      });
      const result = await runtime.interaction.respond(
        lease,
        request as unknown as InteractionResponse,
      );
      return res.status(result.status === 'stale_run' ? 409 : 200).json(result);
    } catch (error) {
      if (error instanceof InteractionContractError) {
        return res.status(409).json({
          error: 'interaction response unavailable', code: 'interaction_unavailable',
        });
      }
      return next(error);
    }
  });

  router.get('/agents/interaction/live', async (req, res, next) => {
    let subscription: Awaited<ReturnType<InteractionLiveHub['subscribe']>> | undefined;
    let keepalive: NodeJS.Timeout | undefined;
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      if (keepalive) clearInterval(keepalive);
      subscription?.close();
    };
    req.once('aborted', close);
    res.once('close', close);
    try {
      if (!runtime.interaction) return res.status(409).json({ error: 'interaction unsupported' });
      interactionLive ??= runtime.interactionLive ?? new InteractionLiveHub({interaction:runtime.interaction});
      if(!interactionLive) return res.status(409).json({error:'interaction unavailable'});
      const ref = run(req.query);
      const lease = ref ? runtime.runs.resolve(ref) : null;
      if (!ref || !lease) return res.status(ref ? 409 : 400).json({
        error: ref ? 'stale agent run' : 'invalid agent run',
      });
      subscription = await interactionLive.subscribe(lease);
      if (closed) {
        subscription.close();
        return;
      }
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ type: 'ready', checkpoint: subscription.checkpoint })}\n\n`);
      keepalive = setInterval(() => {
        if (!closed) res.write(`: keepalive ${Date.now()}\n\n`);
      }, 20_000);
      keepalive.unref?.();
      for await (const event of subscription) {
        if (closed) break;
        const writable = res.write(`data: ${JSON.stringify({ type: 'event', event })}\n\n`);
        if (!writable) {
          await new Promise<void>((resolve) => {
            const done = (): void => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.once('drain', done);
            res.once('close', done);
          });
        }
      }
      close();
      return res.end();
    } catch (error) {
      close();
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: 'interaction live stream unavailable' })}\n\n`);
        return res.end();
      }
      if (error instanceof InteractionLiveHubError || error instanceof InteractionContractError) {
        return res.status(409).json({ error: 'interaction live stream unavailable' });
      }
      return next(error);
    }
  });

  return router;
}
