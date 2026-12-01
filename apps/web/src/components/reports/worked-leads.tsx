'use client';

import Link from 'next/link';
import { Badge, Empty, Notice, Spinner } from '@/components/ui';
import { Modal } from '@/components/ui/modal';
import { describeActivity } from '@/components/leads/lead-panels';
import { fmtDate } from '@/lib/format';
import { useApi } from '@/lib/use-api';

interface Action {
  at: string;
  type: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  remark: string | null;
}

interface WorkedLeads {
  day: string;
  user: { id: string; name: string };
  totals: {
    leads: number;
    calls: number;
    statusChanges: number;
    followUpsDone: number;
    other: number;
    addedOrAssigned: number;
  };
  leads: {
    id: string;
    leadNo: string;
    name: string;
    status: string | null;
    assignedTo: string | null;
    removed: boolean;
    actions: Action[];
  }[];
  callsWithoutLead: Action[];
  truncated: boolean;
}

const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
const at = (iso: string) => time.format(new Date(iso)).toLowerCase();

function Actions({ items }: { items: Action[] }) {
  return (
    <ol className="space-y-1.5">
      {items.map((a, i) => (
        <li key={i} className="flex gap-3 text-sm">
          <span className="tabular w-16 shrink-0 text-xs text-subtle">{at(a.at)}</span>
          <span className="min-w-0 text-ink">
            {describeActivity(a)}
            {a.type === 'status_change' && a.remark && (
              <span className="mt-0.5 block rounded-md bg-canvas px-2.5 py-1.5 text-xs text-muted">
                {a.remark}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The leads one person worked on in one day and what they did on each, opened from a row of the Productivity or
 * Activity report. The figures in the table are counts; this is the work behind them.
 */
export function WorkedLeadsModal({
  userId,
  name,
  day,
  onClose,
}: {
  userId: string;
  name: string;
  day: string;
  onClose: () => void;
}) {
  const { data, error } = useApi<WorkedLeads>('/reports/worked-leads', { userId, day });
  const t = data?.totals;
  return (
    <Modal title={`${name} · ${fmtDate(`${day}T12:00:00`)}`} onClose={onClose} width="max-w-3xl">
      <div className="space-y-4 p-6">
        {error && <Notice tone="bad">{error.message}</Notice>}
        {!data && !error && <Spinner />}
        {data && t && (
          <>
            <p className="text-sm text-muted">
              <strong className="text-ink">{t.leads}</strong> {t.leads === 1 ? 'lead' : 'leads'}{' '}
              worked on · {t.calls} {t.calls === 1 ? 'call' : 'calls'} · {t.statusChanges} status{' '}
              {t.statusChanges === 1 ? 'change' : 'changes'} · {t.followUpsDone} follow-up
              {t.followUpsDone === 1 ? '' : 's'} completed · {t.other} other{' '}
              {t.other === 1 ? 'entry' : 'entries'} (notes, follow-ups set, documents, details)
            </p>
            {t.addedOrAssigned > 0 && (
              <p className="text-sm text-muted">
                This person also added or handed over{' '}
                <strong className="text-ink">{t.addedOrAssigned.toLocaleString('en-IN')}</strong>{' '}
                {t.addedOrAssigned === 1 ? 'lead' : 'leads'} on this day (an import, a new lead or
                an assignment). Those are counted in the Activity report but not listed here.
              </p>
            )}
            {data.truncated && (
              <Notice tone="warn">
                This day has more entries than can be listed here, so the oldest are left out.
              </Notice>
            )}
            {data.leads.length === 0 && data.callsWithoutLead.length === 0 ? (
              t.addedOrAssigned === 0 && (
                <Empty title="Nothing was recorded">
                  No work was recorded for this person on this day.
                </Empty>
              )
            ) : (
              <ul className="space-y-3">
                {data.leads.map((l) => (
                  <li key={l.id} className="rounded-xl border border-line p-4">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      {l.removed ? (
                        <span className="text-sm font-semibold text-muted">
                          {l.leadNo ? `#${l.leadNo} ` : ''}
                          {l.name} (deleted)
                        </span>
                      ) : (
                        <Link
                          href={`/leads/${l.id}`}
                          className="text-sm font-semibold text-brand hover:underline"
                        >
                          #{l.leadNo} {l.name}
                        </Link>
                      )}
                      {l.status && <Badge>{l.status}</Badge>}
                      {l.assignedTo && (
                        <span className="text-xs text-subtle">Assigned to {l.assignedTo}</span>
                      )}
                    </div>
                    <Actions items={l.actions} />
                  </li>
                ))}
                {data.callsWithoutLead.length > 0 && (
                  <li className="rounded-xl border border-dashed border-line p-4">
                    <p className="mb-2 text-sm font-semibold text-muted">
                      Calls not linked to a lead
                    </p>
                    <Actions items={data.callsWithoutLead} />
                  </li>
                )}
              </ul>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
