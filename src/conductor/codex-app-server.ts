import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import path from 'path';
import { type AgentUserRow } from './agent-runner';

type JsonObject = Record<string, unknown>;
type PendingResponse = {
  resolve: (value: JsonObject) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type TurnState = {
  resolve: (output: string) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  output: string;
};

export type CodexAppServerSession = {
  isClosed(): boolean;
  runTurn(prompt: string, timeoutMs: number, title?: string): Promise<string>;
  close(): void;
};

const READ_TIMEOUT_MS = 5000;
const NON_INTERACTIVE_ANSWER = 'This is a non-interactive session. Operator input is unavailable.';

function approvalPolicy(mode: string | null | undefined) {
  return mode === 'auto' || mode === 'plan' ? 'never' : 'on-request';
}

function threadSandbox(mode: string | null | undefined) {
  return mode === 'plan' ? 'read-only' : 'workspace-write';
}

function turnSandboxPolicy(mode: string | null | undefined, cwd: string) {
  if (mode === 'plan') {
    return { type: 'readOnly', networkAccess: false };
  }
  return {
    type: 'workspaceWrite',
    writableRoots: [cwd],
    networkAccess: mode === 'auto',
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

function shouldAutoApprove(mode: string | null | undefined) {
  return mode === 'auto' || mode === 'plan';
}

function parseExtraArgs() {
  const raw = process.env.CODEX_APP_SERVER_EXTRA_ARGS;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
      return parsed;
    }
  } catch {
    // fall through to no extra args
  }
  console.warn('Ignoring CODEX_APP_SERVER_EXTRA_ARGS; expected a JSON array of strings.');
  return [];
}

function codexCommand(agentUser: AgentUserRow) {
  const command = process.env.CODEX_BIN?.trim() || 'codex';
  const args = [...parseExtraArgs()];
  const model = agentUser.agentModel?.trim();
  if (model) {
    args.push('-c', `model=${JSON.stringify(model)}`);
  }
  args.push('app-server');
  return { command, args };
}

function errorWithOutput(message: string, stdout: string, stderr: string) {
  return Object.assign(new Error(message), { stdout, stderr });
}

function responseError(payload: JsonObject) {
  return new Error(`codex app-server response error: ${JSON.stringify(payload)}`);
}

function requestId(payload: JsonObject) {
  const id = payload.id;
  return typeof id === 'number' || typeof id === 'string' ? String(id) : null;
}

function messageMethod(payload: JsonObject) {
  return typeof payload.method === 'string' ? payload.method : null;
}

function approvalAnswerFor(method: string, autoApprove: boolean) {
  if (method === 'item/commandExecution/requestApproval') {
    return { decision: autoApprove ? 'acceptForSession' : 'decline' };
  }
  if (method === 'item/fileChange/requestApproval') {
    return { decision: autoApprove ? 'acceptForSession' : 'decline' };
  }
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    return { decision: autoApprove ? 'approved_for_session' : 'denied' };
  }
  return null;
}

function toolInputAnswer(payload: JsonObject) {
  const params = payload.params as { questions?: { id?: unknown; options?: { label?: unknown }[] }[] } | undefined;
  const questions = params?.questions;
  if (!Array.isArray(questions) || questions.length === 0) return null;

  const answers = questions.reduce<Record<string, { answers: string[] }>>((acc, question) => {
    if (typeof question.id !== 'string') return acc;
    const approvalLabel = question.options
      ?.map(option => option.label)
      .filter((label): label is string => typeof label === 'string')
      .find(label => /^(approve|allow)/i.test(label.trim()));
    acc[question.id] = { answers: [approvalLabel || NON_INTERACTIVE_ANSWER] };
    return acc;
  }, {});

  return Object.keys(answers).length > 0 ? { answers } : null;
}

function permissionGrantAnswer(payload: JsonObject, autoApprove: boolean) {
  if (!autoApprove) return null;
  const params = payload.params as { permissions?: unknown } | undefined;
  const permissions = params?.permissions;
  if (!permissions || typeof permissions !== 'object') {
    return { permissions: {}, scope: 'session' };
  }
  return { permissions, scope: 'session' };
}

class AppServerSession implements CodexAppServerSession {
  private nextId = 1;
  private pending = new Map<string, PendingResponse>();
  private pendingLine = '';
  private threadId: string | null = null;
  private turn: TurnState | null = null;
  private stdout = '';
  private stderr = '';
  private closed = false;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly cwd: string,
    private readonly agentUser: AgentUserRow,
  ) {
    child.stdout.on('data', chunk => this.handleStdout(chunk.toString()));
    child.stderr.on('data', chunk => { this.stderr += chunk.toString(); });
    child.on('error', err => this.failAll(err));
    child.on('close', code => this.failAll(errorWithOutput(`codex app-server exited with code ${code}`, this.stdout, this.stderr)));
  }

  async initialize() {
    await this.sendRequest('initialize', {
      capabilities: { experimentalApi: true },
      clientInfo: {
        name: 'linear-gratis-conductor',
        title: 'Linear Gratis Conductor',
        version: '0.1.0',
      },
    });
    this.sendNotification('initialized', {});

    const result = await this.sendRequest('thread/start', {
      model: this.agentUser.agentModel || null,
      cwd: this.cwd,
      approvalPolicy: approvalPolicy(this.agentUser.permissionMode),
      sandbox: threadSandbox(this.agentUser.permissionMode),
      ephemeral: true,
      dynamicTools: [],
      experimentalRawEvents: false,
      persistExtendedHistory: false,
    });

    const thread = result.thread as { id?: unknown } | undefined;
    if (typeof thread?.id !== 'string') {
      throw errorWithOutput(`codex app-server returned invalid thread payload: ${JSON.stringify(result)}`, this.stdout, this.stderr);
    }
    this.threadId = thread.id;
  }

  async runTurn(prompt: string, timeoutMs: number, title = 'Issue workflow') {
    if (this.closed) throw errorWithOutput('codex app-server session is closed', this.stdout, this.stderr);
    if (!this.threadId) throw new Error('codex app-server session is not initialized');
    if (this.turn) throw new Error('codex app-server turn is already running');

    const result = await this.sendRequest('turn/start', {
      threadId: this.threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
      cwd: this.cwd,
      title,
      approvalPolicy: approvalPolicy(this.agentUser.permissionMode),
      sandboxPolicy: turnSandboxPolicy(this.agentUser.permissionMode, this.cwd),
      model: this.agentUser.agentModel || null,
    });

    const turn = result.turn as { id?: unknown } | undefined;
    if (typeof turn?.id !== 'string') {
      throw errorWithOutput(`codex app-server returned invalid turn payload: ${JSON.stringify(result)}`, this.stdout, this.stderr);
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = errorWithOutput('codex app-server turn timed out', this.stdout, this.stderr);
        this.turn = null;
        reject(err);
      }, timeoutMs);
      this.turn = { resolve, reject, timer, output: '' };
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(errorWithOutput('codex app-server session closed', this.stdout, this.stderr));
    }
    this.pending.clear();
    if (this.turn) {
      clearTimeout(this.turn.timer);
      this.turn.reject(errorWithOutput('codex app-server session closed', this.stdout, this.stderr));
      this.turn = null;
    }
    if (!this.child.killed) {
      this.child.kill('SIGTERM');
    }
  }

  isClosed() {
    return this.closed;
  }

  private sendRequest(method: string, params: unknown) {
    const id = this.nextId++;
    this.send({ method, id, params });
    return new Promise<JsonObject>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        reject(errorWithOutput(`codex app-server response timed out for ${method}`, this.stdout, this.stderr));
      }, READ_TIMEOUT_MS);
      this.pending.set(String(id), { resolve, reject, timer });
    });
  }

  private sendNotification(method: string, params: unknown) {
    this.send({ method, params });
  }

  private send(payload: unknown) {
    if (this.closed) throw errorWithOutput('codex app-server session is closed', this.stdout, this.stderr);
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleStdout(text: string) {
    this.stdout += text;
    const lines = (this.pendingLine + text).split(/\r?\n/);
    this.pendingLine = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) this.handleLine(line);
    }
  }

  private handleLine(line: string) {
    let payload: JsonObject;
    try {
      payload = JSON.parse(line) as JsonObject;
    } catch {
      return;
    }

    const id = requestId(payload);
    if (id && this.pending.has(id)) {
      const pending = this.pending.get(id)!;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if ('error' in payload) pending.reject(responseError(payload));
      else pending.resolve((payload.result as JsonObject | undefined) ?? {});
      return;
    }

    const method = messageMethod(payload);
    if (!method) return;

    if (id && this.handleServerRequest(id, method, payload)) return;
    this.handleNotification(method, payload);
  }

  private handleServerRequest(id: string, method: string, payload: JsonObject) {
    const autoApprove = shouldAutoApprove(this.agentUser.permissionMode);
    const approvalAnswer = approvalAnswerFor(method, autoApprove);
    if (approvalAnswer) {
      this.send({ id: Number.isNaN(Number(id)) ? id : Number(id), result: approvalAnswer });
      if (!autoApprove) this.failTurn(`codex app-server requested approval for ${method}`);
      return true;
    }

    if (method === 'item/tool/requestUserInput') {
      const answer = toolInputAnswer(payload);
      if (answer) {
        this.send({ id: Number.isNaN(Number(id)) ? id : Number(id), result: answer });
        return true;
      }
      this.failTurn('codex app-server requested user input');
      return true;
    }

    if (method === 'item/permissions/requestApproval') {
      const answer = permissionGrantAnswer(payload, autoApprove && this.agentUser.permissionMode === 'auto');
      if (answer) {
        this.send({ id: Number.isNaN(Number(id)) ? id : Number(id), result: answer });
        return true;
      }
      this.failTurn('codex app-server requested additional permissions');
      return true;
    }

    this.send({ id: Number.isNaN(Number(id)) ? id : Number(id), error: { code: -32601, message: `Unsupported request: ${method}` } });
    this.failTurn(`codex app-server sent unsupported request: ${method}`);
    return true;
  }

  private handleNotification(method: string, payload: JsonObject) {
    if (method === 'turn/completed') {
      if (!this.turn) return;
      const turn = this.turn;
      this.turn = null;
      clearTimeout(turn.timer);
      turn.resolve(turn.output || this.stdout);
      return;
    }

    if (method === 'turn/failed' || method === 'turn/cancelled') {
      this.failTurn(`codex app-server ${method}: ${JSON.stringify(payload.params ?? payload)}`);
      return;
    }

    const text = this.extractText(payload);
    if (text && this.turn) {
      this.turn.output += text;
    }
  }

  private extractText(payload: JsonObject) {
    const params = payload.params as JsonObject | undefined;
    const candidates = [
      params?.delta,
      params?.text,
      params?.message,
      params?.output,
    ];
    return candidates.find((value): value is string => typeof value === 'string') ?? '';
  }

  private failTurn(message: string) {
    if (!this.turn) return;
    const turn = this.turn;
    this.turn = null;
    clearTimeout(turn.timer);
    turn.reject(errorWithOutput(message, this.stdout, this.stderr));
  }

  private failAll(error: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (this.turn) {
      clearTimeout(this.turn.timer);
      this.turn.reject(error);
      this.turn = null;
    }
  }
}

export async function startCodexAppServerSession(
  agentUser: AgentUserRow,
  cwd: string,
): Promise<CodexAppServerSession> {
  const resolvedCwd = path.resolve(cwd);
  const { command, args } = codexCommand(agentUser);
  const child = spawn(command, args, { cwd: resolvedCwd, stdio: ['pipe', 'pipe', 'pipe'] });
  const session = new AppServerSession(child, resolvedCwd, agentUser);

  try {
    await session.initialize();
    return session;
  } catch (err) {
    session.close();
    throw err;
  }
}
