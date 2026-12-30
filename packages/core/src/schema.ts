import type { LogEvent, EventType, StepStatus } from './types';

const EVENT_TYPES: EventType[] = ['action_start', 'step', 'action_end'];
const STATUSES: StepStatus[] = ['success', 'failure', 'skipped'];
const TRACE_ID = /^[0-9a-f]{32}$/;

/**
 * Detail keys that must never reach the store (R3). Services should not send them,
 * but the ingester strips them as a second line of defence.
 */
const FORBIDDEN_DETAIL_KEYS = /(^|_)(name|email|prompt|response_body|completion|content|document|text|address|phone)s?$/i;

export interface ParseResult {
  event?: LogEvent;
  error?: string;
}

/**
 * Parse one CloudWatch log message into a LogEvent. Messages may carry a runtime prefix
 * (Lambda writes "2026-11-13T01:31:00.000Z <requestId> INFO {...}"), so we read from the first "{".
 */
export function parseLogMessage(message: string): ParseResult {
  const { events, error } = parseLogMessages(message);
  return events.length ? { event: events[0] } : { error };
}

/**
 * Every action log event in one CloudWatch message. A service's output can reach CloudWatch with
 * other lines stuck to the event's own (a traceback, or a second event), and reading the message
 * as a single JSON value would drop all of it.
 */
export function parseLogMessages(message: string): { events: LogEvent[]; error?: string } {
  const events: LogEvent[] = [];
  let error: string | undefined;
  let at = message.indexOf('{');
  if (at < 0) return { events, error: 'not json' };
  while (at >= 0) {
    const end = objectEnd(message, at);
    let raw: unknown;
    try {
      if (end > at) raw = JSON.parse(message.slice(at, end));
    } catch {
      // not JSON after all: look for the next object
    }
    if (raw === undefined) {
      error ??= 'invalid json';
      at = message.indexOf('{', at + 1);
      continue;
    }
    const parsed = validateEvent(raw);
    if (parsed.event) events.push(parsed.event);
    else error ??= parsed.error;
    at = message.indexOf('{', end);
  }
  return events.length ? { events } : { events, error };
}

/** Index just past the object that opens at `start`, or -1 if it never closes. */
function objectEnd(s: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

export function validateEvent(raw: unknown): ParseResult {
  if (!raw || typeof raw !== 'object') return { error: 'not an object' };
  const r = raw as Record<string, unknown>;
  const eventType = r.event_type as EventType;
  if (!EVENT_TYPES.includes(eventType)) return { error: 'bad event_type' };

  const actionId = String(r.action_id ?? '').toLowerCase();
  if (!TRACE_ID.test(actionId) || /^0+$/.test(actionId)) return { error: 'bad action_id' };

  const component = str(r.component);
  if (!component) return { error: 'missing component' };
  const actorId = str(r.actor_id);
  if (!actorId) return { error: 'missing actor_id' };

  const startedAt = toIso(r.started_at);
  if (!startedAt) return { error: 'bad started_at' };

  const ev: LogEvent = {
    event_type: eventType,
    action_id: actionId,
    component,
    actor_id: actorId,
    started_at: startedAt,
    case_id: str(r.case_id) || null,
  };
  const sessionId = str(r.session_id);
  if (sessionId) {
    if (sessionId.length > 128) return { error: 'bad session_id' };
    ev.session_id = sessionId;
  }
  const role = str(r.actor_role);
  if (role) ev.actor_role = role.slice(0, 64);

  if (eventType === 'action_start') {
    const t = str(r.action_type);
    if (!t) return { error: 'missing action_type' };
    ev.action_type = t;
  }

  if (eventType === 'step') {
    const stepId = str(r.step_id);
    const stepName = str(r.step_name);
    if (!stepId) return { error: 'missing step_id' };
    if (!stepName) return { error: 'missing step_name' };
    ev.step_id = stepId;
    ev.step_name = stepName;
    ev.parent_step_id = str(r.parent_step_id) || null;
    if (r.response_code !== undefined && r.response_code !== null) ev.response_code = String(r.response_code);
  }

  if (eventType === 'step' || eventType === 'action_end') {
    const status = r.status as StepStatus;
    if (!STATUSES.includes(status)) return { error: 'bad status' };
    ev.status = status;
    const latency = Number(r.latency_ms);
    if (!Number.isFinite(latency) || latency < 0) return { error: 'bad latency_ms' };
    ev.latency_ms = Math.round(latency);
  }

  if (r.action_type && !ev.action_type) ev.action_type = str(r.action_type);
  if (r.details && typeof r.details === 'object' && !Array.isArray(r.details)) {
    ev.details = sanitizeDetails(r.details as Record<string, unknown>);
  }
  return { event: ev };
}

/** Keep only scalar values and arrays of scalars; drop keys that look like personal data or content. */
export function sanitizeDetails(details: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (FORBIDDEN_DETAIL_KEYS.test(k)) continue;
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) {
      if (typeof v === 'string' && v.length > 200) continue; // long strings are content, not codes
      out[k] = v;
    } else if (Array.isArray(v) && v.every((x) => ['string', 'number'].includes(typeof x))) {
      out[k] = v.slice(0, 50);
    }
  }
  return out;
}

function str(v: unknown): string {
  return v === undefined || v === null ? '' : String(v).trim();
}

function toIso(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
