import { normalizeAgentCli } from '../lib/agent-cli';
import {
  commandForAgentCliWithNormalization,
  runAgent,
  type AgentUserRow,
} from './agent-runner';
import {
  startCodexAppServerSession,
  type CodexAppServerSession,
} from './codex-app-server';

type CachedIssueSession = {
  session: CodexAppServerSession;
  agentUserId: string | null;
  agentModel: string | null;
  permissionMode: string | null;
  workingDirectory: string;
};

const codexIssueSessions = new Map<string, CachedIssueSession>();

function normalizeSessionMode(value: string | null | undefined) {
  return value === 'workflow_chain' ? 'workflow_chain' : 'per_invocation';
}

function cacheKeyChanged(cached: CachedIssueSession, agentUser: AgentUserRow, workingDirectory: string) {
  return cached.session.isClosed() ||
    cached.agentUserId !== (agentUser.id ?? null) ||
    cached.agentModel !== (agentUser.agentModel ?? null) ||
    cached.permissionMode !== (agentUser.permissionMode ?? null) ||
    cached.workingDirectory !== workingDirectory;
}

async function runCodexPerInvocation(
  agentUser: AgentUserRow,
  prompt: string,
  workingDirectory: string,
  timeoutMs: number,
  title: string,
) {
  const session = await startCodexAppServerSession(agentUser, workingDirectory);
  try {
    return await session.runTurn(prompt, timeoutMs, title);
  } finally {
    session.close();
  }
}

async function runCodexWorkflowChain(
  agentUser: AgentUserRow,
  prompt: string,
  workingDirectory: string,
  timeoutMs: number,
  issueId: string,
  title: string,
) {
  const existing = codexIssueSessions.get(issueId);
  if (existing && cacheKeyChanged(existing, agentUser, workingDirectory)) {
    existing.session.close();
    codexIssueSessions.delete(issueId);
  }

  let cached = codexIssueSessions.get(issueId);
  if (!cached) {
    cached = {
      session: await startCodexAppServerSession(agentUser, workingDirectory),
      agentUserId: agentUser.id ?? null,
      agentModel: agentUser.agentModel ?? null,
      permissionMode: agentUser.permissionMode ?? null,
      workingDirectory,
    };
    codexIssueSessions.set(issueId, cached);
  }

  return cached.session.runTurn(prompt, timeoutMs, title);
}

export async function runIssueAgent(
  agentUser: AgentUserRow,
  prompt: string,
  workingDirectory: string,
  timeoutMs: number,
  issueId: string,
) {
  const agentCli = normalizeAgentCli(agentUser.agentCli);
  if (agentCli !== 'codex') {
    const spec = commandForAgentCliWithNormalization(agentUser, prompt);
    return runAgent(spec, workingDirectory, timeoutMs);
  }

  const title = `Issue ${issueId}`;
  return normalizeSessionMode(agentUser.codexSessionMode) === 'workflow_chain'
    ? runCodexWorkflowChain(agentUser, prompt, workingDirectory, timeoutMs, issueId, title)
    : runCodexPerInvocation(agentUser, prompt, workingDirectory, timeoutMs, title);
}

export function closeCodexIssueSession(issueId: string) {
  const cached = codexIssueSessions.get(issueId);
  if (!cached) return;
  cached.session.close();
  codexIssueSessions.delete(issueId);
}

export function closeAllCodexIssueSessions() {
  for (const cached of codexIssueSessions.values()) {
    cached.session.close();
  }
  codexIssueSessions.clear();
}
