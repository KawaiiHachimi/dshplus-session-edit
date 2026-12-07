import { randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { validateSessionLog } from '@deepseek-ai/dsh-session-store';
import { rewriteSupportProblems } from './compat.js';
import { isHuman, rewriteSeed } from './plan.js';
import { fail, SessionEditError } from './errors.js';

export function historyUpdatedFailure(error) {
  return new SessionEditError(
    'regeneration-failed',
    'The edited history was updated, but regeneration could not be confirmed. Open this session to check its state.',
    { historyUpdated: true },
    { cause: error },
  );
}

// The tested DSH runtime exposes its complete, ordered agent teardown as a
// labeled Cordis effect. Calling it drains the driver, closes the writer and
// unregisters the agent/session; disposing just agent.ctx would miss those steps.
// The effect lives on the fiber of whichever Context created the Agent, so every
// loaded fiber and its ancestors are searched; Cordis 4.2 gives the root Context
// no fiber of its own.
function candidateFibers(ctx) {
  const seen = new Set();
  const fibers = [];
  const include = start => {
    let fiber = start;
    while (fiber && !seen.has(fiber)) {
      seen.add(fiber);
      fibers.push(fiber);
      fiber = fiber.parent?.fiber;
    }
  };
  include(ctx.fiber);
  for (const runtime of ctx.registry?.values?.() ?? []) {
    for (const fiber of runtime?.fibers ?? []) include(fiber);
  }
  return fibers;
}

function teardownFor(ctx, agent) {
  const label = 'agentLoop.lifecycle(' + agent.id + ')';
  try {
    for (const fiber of candidateFibers(ctx)) {
      const dispose = [...(fiber._disposables ?? [])].find(
        effect => typeof effect === 'function' && effect[Symbol.for('cordis.effect')]?.label === label,
      );
      if (dispose) return dispose;
    }
  } catch {
    // A changed Cordis effect layout only makes history rewriting unavailable.
  }
  fail('unsupported-runtime', 'This agent runtime does not support history regeneration.');
}

/** Make a rename durable on POSIX; Windows has no directory fsync handle. */
async function syncDirectory(path) {
  if (process.platform === 'win32') return;
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function rewriteHistory(ctx, snapshot, plan, now) {
  // rewriteSeed emits v4 events. Reading and native continuation do not rewrite
  // that representation, so a format change must not prevent plugin startup.
  if (snapshot.header.version !== 4) {
    fail('unsupported-format', 'History regeneration requires DSH session format v4.');
  }
  const persistence = ctx.sessionPersistence;
  const cache = ctx.get?.('sessionProjectionCache');
  const problems = rewriteSupportProblems(ctx);
  if (problems.length > 0) {
    fail('unsupported-backend', `History regeneration requires DSH JSONL session storage (${problems.join('; ')}).`);
  }

  const live = ctx.agents.get(plan.sessionId);
  if (live?.phase?.kind === 'maintenance') {
    fail('source-running', 'The session is running maintenance work. Try again when it finishes.');
  }
  const dispose = live ? teardownFor(ctx, live) : undefined;
  let retired = false;
  let committed = false;
  let handle;
  let temporary;
  let failure;
  let result;
  try {
    if (live) {
      if (live.status === 'running') {
        live.cancel({ kind: 'user' });
        await live.whenIdle();
      }
      retired = true;
      await dispose();
    }
    handle = await persistence.open(plan.sessionId, 'write');
    const { events } = await handle.read();
    // With no live Agent to retire nothing in this process explains a moved
    // head: another window appended after the snapshot, and truncating that
    // write here would silently lose it.
    if (!live) {
      const previousHead = snapshot.cursor ?? snapshot.events.at(-1)?.seq ?? -1;
      const currentHead = events.at(-1)?.seq ?? -1;
      if (currentHead !== previousHead) {
        fail('session-changed', 'The session changed. Refresh and try again.');
      }
    }
    const target = events[plan.eventSeq];
    if (!isHuman(target ?? {}) || target.data.id !== plan.messageId) {
      fail('session-changed', 'The selected message changed. Reopen it and try again.');
    }
    const message = {
      ...target.data,
      id: createUserMessage({ content: plan.content, source: target.data.source }).id,
      content: plan.content,
    };
    const seed = rewriteSeed({
      ...snapshot, header: handle.header, events, inheritedEventCount: handle.inheritedEventCount,
    }, plan, message, now);
    result = { editedSeq: seed.editedSeq, headSeq: seed.events.length - 1 };
    // Validate the rewritten log with the host's own check, including surface
    // replay through the registered projections, so a seed that no backend
    // would accept fails here before anything is replaced.
    validateSessionLog(
      handle.header,
      seed.events,
      seed.inheritedEventCount,
      undefined,
      ctx.sessions.messageProjections,
    );
    const location = persistence.locate(handle.header);
    if (location.kind !== 'jsonl' || !isAbsolute(location.path)) {
      fail('unsupported-backend', 'History regeneration requires local JSONL session storage.');
    }
    const bytes = await persistence.encodeMaterialization(handle.header, seed.inheritedEventCount, seed.events);
    temporary = location.path + '.session-edit-' + randomUUID() + '.tmp';
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    // A projection checkpoint can have a higher watermark than the rewritten
    // log. Drop it after the old lifecycle's final writes have drained.
    await cache?.table.delete(plan.sessionId);
    if (ctx.sessionPersistence.identity !== persistence.identity || ctx.sessions.get(plan.sessionId)) {
      fail('session-changed', 'The session was activated again before its history could be replaced.');
    }
    await rename(temporary, location.path);
    committed = true;
    temporary = undefined;
    await syncDirectory(dirname(location.path)).catch(error => {
      ctx.logger?.warn?.(`session-edit: could not fsync ${dirname(location.path)}: ${String(error)}`);
    });
  } catch (error) {
    failure = error;
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => {});
    try { await handle?.close(); } catch (error) { failure ??= error; }
  }
  if (failure) {
    // A failed pre-commit attempt still has its original durable history.
    // Republish it so native clients do not remain in the removed state.
    if (retired && !committed) {
      await ctx.sessionController.resolveAgent(plan.sessionId).catch(error => {
        ctx.logger?.warn?.(`session-edit: could not republish ${plan.sessionId}: ${String(error)}`);
      });
    }
    throw committed ? historyUpdatedFailure(failure) : failure;
  }
  return result;
}
