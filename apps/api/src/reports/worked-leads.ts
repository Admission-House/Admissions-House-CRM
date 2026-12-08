/**
 * "Which leads did this person work on that day?": the lines behind the counts in the Productivity and
 * Activity reports. The reports count calls, status changes and finished follow-ups; this turns the same
 * records into a list grouped by lead, so a manager can see what was actually done and not only how much.
 */

/** One thing a person did, as it comes out of the database. */
export interface WorkedRow {
  /** Null for a call that is not tied to a lead (a missed call from an unknown number). */
  leadId: string | null;
  at: Date;
  kind: 'call' | 'activity' | 'followup_done';
  /** The history type, for 'activity' rows (note, status_change, followup, document...). */
  type: string | null;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  remark: string | null;
  /** For 'call' rows. */
  direction: string | null;
  outcome: string | null;
  durationSec: number | null;
  via: string | null;
  /** For 'followup_done' rows: the note the follow-up carried. */
  note: string | null;
}

/** An action in the same shape the lead's own history uses, so the screen can describe it the same way. */
export interface WorkedAction {
  at: string;
  type: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  remark: string | null;
}

export interface WorkedLead {
  id: string;
  leadNo: string;
  name: string;
  status: string | null;
  assignedTo: string | null;
  /** The lead has been deleted: its number is kept so it can be told apart, but not its name. */
  removed: boolean;
  actions: WorkedAction[];
}

export interface WorkedTotals {
  leads: number;
  calls: number;
  statusChanges: number;
  followUpsDone: number;
  /** Notes, documents, shortlists, details changed and follow-ups set. */
  other: number;
}

const OUTCOME_WORDS: Record<string, string> = {
  connected: 'connected',
  not_picked: 'not picked',
  busy: 'busy',
  failed: 'switched off or not reachable',
  missed: 'missed',
  ringing: 'ringing',
  requested: 'dialled, result not entered',
};

/** "Outgoing call connected, 2 min 5 s", with the way it was recorded when it was not a provider call. */
export function callText(
  r: Pick<WorkedRow, 'direction' | 'outcome' | 'durationSec' | 'via'>,
): string {
  const who = r.direction === 'incoming' ? 'Incoming' : 'Outgoing';
  const outcome = OUTCOME_WORDS[r.outcome ?? ''] ?? (r.outcome ?? 'ended').replace(/_/g, ' ');
  const secs = r.durationSec ?? 0;
  const talk =
    r.outcome === 'connected' && secs > 0 ? `, ${Math.floor(secs / 60)} min ${secs % 60} s` : '';
  const how =
    r.via === 'manual'
      ? r.outcome === 'requested'
        ? ' (from own mobile)'
        : ' (written down by hand)'
      : r.via === 'app'
        ? ' (in the CRM)'
        : '';
  return `${who} call ${outcome}${talk}${how}`;
}

export function toAction(r: WorkedRow): WorkedAction {
  const at = r.at.toISOString();
  if (r.kind === 'call')
    return { at, type: 'call', field: null, oldValue: null, newValue: null, remark: callText(r) };
  if (r.kind === 'followup_done')
    return {
      at,
      type: 'followup',
      field: 'done',
      oldValue: null,
      newValue: null,
      remark: r.note ? `Follow-up completed: ${r.note}` : 'Follow-up completed',
    };
  return {
    at,
    type: r.type ?? 'note',
    field: r.field,
    oldValue: r.oldValue,
    newValue: r.newValue,
    remark: r.remark,
  };
}

export function totalsOf(rows: WorkedRow[], leads: number): WorkedTotals {
  const t: WorkedTotals = { leads, calls: 0, statusChanges: 0, followUpsDone: 0, other: 0 };
  for (const r of rows) {
    if (r.kind === 'call') t.calls++;
    else if (r.kind === 'followup_done') t.followUpsDone++;
    else if (r.type === 'status_change') t.statusChanges++;
    else t.other++;
  }
  return t;
}

/**
 * Groups the rows by lead. Within a lead the actions run in the order they happened; the leads come
 * most recently worked first. Rows for a lead that no longer exists are kept under "Removed lead" so
 * the counts above still add up to what the report said.
 */
export function groupByLead(
  rows: WorkedRow[],
  leads: Map<string, Omit<WorkedLead, 'actions'>>,
): { leads: WorkedLead[]; withoutLead: WorkedAction[] } {
  const byLead = new Map<string, WorkedLead>();
  const withoutLead: WorkedAction[] = [];
  for (const r of [...rows].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (!r.leadId) {
      withoutLead.push(toAction(r));
      continue;
    }
    let l = byLead.get(r.leadId);
    if (!l) {
      const known = leads.get(r.leadId);
      l = {
        id: r.leadId,
        leadNo: known?.leadNo ?? '',
        name: known?.name ?? 'Removed lead',
        status: known?.status ?? null,
        assignedTo: known?.assignedTo ?? null,
        removed: known?.removed ?? true,
        actions: [],
      };
      byLead.set(r.leadId, l);
    }
    l.actions.push(toAction(r));
  }
  const last = (l: WorkedLead) => l.actions[l.actions.length - 1]!.at;
  return {
    leads: [...byLead.values()].sort((a, b) => last(b).localeCompare(last(a))),
    withoutLead,
  };
}
