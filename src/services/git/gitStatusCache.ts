import type { RemoteInfo, GitStatus } from "@/types";
import { getGitStatus, getRemotes } from "./index";

export interface ProjectGitSummary {
  status: GitStatus;
  remotes: RemoteInfo[];
}

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

const DEFAULT_TTL_MS = 30_000;
const MAX_CONCURRENCY = 4;

const summaryCache = new Map<string, CacheEntry<ProjectGitSummary>>();
const inFlight = new Map<string, Promise<ProjectGitSummary>>();

let activeCount = 0;
const queue: Array<() => void> = [];

function runLimited<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeCount += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeCount -= 1;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (activeCount < MAX_CONCURRENCY) {
      start();
    } else {
      queue.push(start);
    }
  });
}

/**
 * 带 30s TTL 缓存、并发限流（最多 4 路）与同路径去重的 Git 摘要查询。
 * 彻底消除每次切回书架同时拉起 N×2 个 git 子进程，并被 ProjectCard 与「只看有修改」筛选共用。
 */
export function getCachedProjectGitSummary(
  projectPath: string,
  options?: { force?: boolean; ttlMs?: number },
): Promise<ProjectGitSummary> {
  const ttl = options?.ttlMs ?? DEFAULT_TTL_MS;
  if (!options?.force) {
    const cached = summaryCache.get(projectPath);
    if (cached && Date.now() - cached.fetchedAt < ttl) {
      return Promise.resolve(cached.value);
    }
  }

  const pending = inFlight.get(projectPath);
  if (pending) return pending;

  const promise = runLimited(async () => {
    const [status, remotes] = await Promise.all([
      getGitStatus(projectPath),
      getRemotes(projectPath),
    ]);
    const value: ProjectGitSummary = { status, remotes };
    summaryCache.set(projectPath, { value, fetchedAt: Date.now() });
    return value;
  }).finally(() => {
    inFlight.delete(projectPath);
  });

  inFlight.set(projectPath, promise);
  return promise;
}

export function invalidateProjectGitCache(projectPath?: string): void {
  if (projectPath) {
    summaryCache.delete(projectPath);
  } else {
    summaryCache.clear();
  }
}
