// Central inventory of host APIs this plugin depends on. DSH is prerelease and
// moves these between packages and overloads often, so a missing capability is
// reported as one readable list instead of surfacing as a TypeError later.

const missingMethods = (value, names) =>
  names.filter(name => typeof value?.[name] !== 'function').map(name => `${name}()`);

/**
 * Host capabilities every inspection or execution needs.
 * @param ctx - plugin context with its injected services present.
 * @returns human-readable descriptions of missing APIs.
 */
export function coreSupportProblems(ctx) {
  const problems = [];
  const service = name => {
    try {
      return ctx.get(name);
    } catch {
      return undefined;
    }
  };
  const query = service('sessionQuery');
  const controller = service('sessionController');
  const agents = service('agents');
  const persistence = service('sessionPersistence');
  const registry = service('workspaceRegistry');
  if (typeof query?.observeSession !== 'function') problems.push('sessionQuery.observeSession()');
  if (typeof controller?.resolveAgent !== 'function') problems.push('sessionController.resolveAgent()');
  if (typeof agents?.get !== 'function') problems.push('agents.get()');
  if (typeof persistence?.stat !== 'function') problems.push('sessionPersistence.stat()');
  for (const name of missingMethods(ctx.sessions, ['get', 'flush'])) problems.push(`sessions.${name}`);
  if (!Array.isArray(ctx.sessions?.messageProjections)) problems.push('sessions.messageProjections');
  if (!Array.isArray(registry?.archivedSessionIds)) problems.push('workspaceRegistry.archivedSessionIds');
  return problems;
}

/**
 * Additional capabilities the atomic history rewrite needs: the local JSONL
 * materialization path and the projection cache invalidation entry.
 * @param ctx - plugin context with its injected services present.
 * @returns human-readable descriptions of missing APIs.
 */
export function rewriteSupportProblems(ctx) {
  const problems = [];
  const persistence = ctx.get('sessionPersistence');
  for (const name of missingMethods(persistence, ['open', 'stat'])) {
    problems.push(`sessionPersistence.${name}`);
  }
  for (const name of missingMethods(persistence, ['locate', 'encodeMaterialization'])) {
    // Both are JSONL-only members; another storage backend legitimately lacks them.
    problems.push(`JSONL storage ${name}`);
  }
  const cache = ctx.get?.('sessionProjectionCache');
  if (cache && typeof cache.table?.delete !== 'function') {
    problems.push('sessionProjectionCache.table.delete()');
  }
  return problems;
}

