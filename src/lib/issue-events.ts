export type IssueEventType = 'issue.created' | 'issue.updated' | 'issue.deleted';

export type IssueEvent = {
  type: IssueEventType;
  issueId: string;
  teamId: string;
  statusId: string | null;
  sortOrder: number;
  assigneeId: string | null;
  projectId: string | null;
  priority: 'no_priority' | 'urgent' | 'high' | 'medium' | 'low';
  labelIds: string[];
  changedFields: string[];
  updatedAt: string;
};

const subscribers = new Set<(event: IssueEvent) => void>();

export function subscribeToIssueEvents(fn: (event: IssueEvent) => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function publishIssueEvent(event: IssueEvent) {
  subscribers.forEach(fn => fn(event));
}
