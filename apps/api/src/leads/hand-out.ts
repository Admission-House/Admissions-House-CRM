/**
 * Handing leads out of the lead dump: each chosen counsellor gets up to `perPerson` leads, dealt one at a time in turn so
 * that, when there are not enough leads for everyone, nobody gets a full pile while another gets none. The leads are dealt
 * in the order given (the oldest first), so the oldest leads are the first to be worked.
 */
export function dealOut<T extends { id: string }>(
  leadIds: readonly string[],
  people: readonly T[],
  perPerson: number,
): Map<string, string[]> {
  const dealt = new Map<string, string[]>(people.map((p) => [p.id, []]));
  if (people.length === 0 || perPerson < 1) return dealt;
  const most = Math.min(leadIds.length, people.length * perPerson);
  for (let i = 0; i < most; i++) {
    // Lead i goes to person i % n. Because at most n * perPerson leads are dealt, nobody can pass `perPerson`.
    const turn = people[i % people.length]!;
    dealt.get(turn.id)!.push(leadIds[i]!);
  }
  return dealt;
}

/** Why a counsellor is not given leads right now, in a word the screen turns into a sentence. */
export type NotReady =
  'not_checked_in' | 'checked_out' | 'on_leave' | 'on_break' | 'auto_off' | 'not_chosen';

/** One run of a take-back or a hand-out, as the audit log holds it. */
export interface DumpRun {
  at: Date;
  actorId: string | null;
  actorName: string | null;
  action: 'take_back' | 'hand_out';
  leads: number;
  /** Take back: who the leads came from. Hand out: who got them. */
  people: { name: string; leads: number }[];
}

export interface DumpLogLine extends DumpRun {
  /** How many runs were joined into this line. */
  runs: number;
}

/** Runs of the same person doing the same thing this close together are one line of the record. */
const SAME_ACTION_WITHIN_MS = 10 * 60_000;

/**
 * Turns the runs (newest first) into the lines of the record. A large take-back is done in runs of a few thousand
 * leads one after the other; the record shows that as one line, with the people's numbers added up.
 */
export function mergeRuns(newestFirst: readonly DumpRun[]): DumpLogLine[] {
  const lines: (DumpLogLine & { oldest: Date })[] = [];
  for (const run of newestFirst) {
    const last = lines[lines.length - 1];
    // `run` is older than everything already in `last`: it joins when it is close to the oldest run of that line.
    if (
      last &&
      last.actorId === run.actorId &&
      last.action === run.action &&
      last.oldest.getTime() - run.at.getTime() <= SAME_ACTION_WITHIN_MS
    ) {
      last.leads += run.leads;
      last.runs += 1;
      last.oldest = run.at;
      for (const p of run.people) {
        const seen = last.people.find((x) => x.name === p.name);
        if (seen) seen.leads += p.leads;
        else last.people.push({ ...p });
      }
    } else {
      lines.push({ ...run, people: run.people.map((p) => ({ ...p })), runs: 1, oldest: run.at });
    }
  }
  return lines.map((l) => ({
    at: l.at,
    actorId: l.actorId,
    actorName: l.actorName,
    action: l.action,
    leads: l.leads,
    people: l.people,
    runs: l.runs,
  }));
}
