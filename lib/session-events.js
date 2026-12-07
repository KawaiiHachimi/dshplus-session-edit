// Session event vocabulary the rewrite understands.
//
// A rewrite keeps the prefix, replaces one user message and drops the suffix.
// Only self-contained session-level configuration events from the suffix are
// carried forward verbatim; transcript, tool, turn, approval, job, schedule and
// feedback records belong to the discarded suffix and stay discarded.
//
// DSH adds configuration events over time: when an upgrade guide names a new
// one, add it here and bump engines.dsh so older hosts refuse instead of
// silently resetting that setting on the next edit.

/** Configuration events whose latest value survives a rewrite. */
export const RETAINED_SETTINGS = new Set([
  'session/title',
  'permission/preset',
  'sandbox/mode',
  'approval/policy',
  'agent-preset/selected',
  'workspace-root/change',
  'plan/mode',
  'goal/change',
  'team/mode',
  'subagent/model-selection-policy',
]);

/** Events activation may append when a cold continuation resolves its Agent. */
export const SETUP_EVENTS = new Set([
  ...RETAINED_SETTINGS,
  'session/end-seed',
  'model/selection',
]);
