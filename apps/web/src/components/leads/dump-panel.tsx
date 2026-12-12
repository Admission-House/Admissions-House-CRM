'use client';

import { Archive, Send } from 'lucide-react';
import { Button, Card, Notice, Spinner } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { useApi } from '@/lib/use-api';

interface Line {
  at: string;
  actorName: string | null;
  action: 'take_back' | 'hand_out';
  leads: number;
  runs: number;
  people: { name: string; leads: number }[];
}

interface Summary {
  inDump: {
    total: number;
    open: number;
    closed: number;
    openOnline: number;
    openRegular: number;
    openOther: number;
    online: number;
    regular: number;
    other: number;
  };
  takenBack: { today: number; allTime: number };
  handedOut: { today: number; allTime: number };
  log: Line[];
}

const n = (v: number) => v.toLocaleString('en-IN');

function Tile({
  title,
  big,
  children,
}: {
  title: string;
  big: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{title}</p>
      <p className="tabular mt-1 text-2xl font-semibold text-ink">{big}</p>
      {children && <div className="mt-1 text-xs text-muted">{children}</div>}
    </div>
  );
}

/**
 * The Super Admins' view of the lead dump: how many leads it holds now, how many were taken back from counsellors and
 * handed out again (today and in all), and a record of each. Every Super Admin sees the same figures.
 */
export function DumpPanel({ version, onHandOut }: { version: number; onHandOut: () => void }) {
  const { data, error } = useApi<Summary>('/leads/dump/summary', { v: version });
  if (error) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Spinner />;
  const { inDump, takenBack, handedOut, log } = data;

  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 text-brand" aria-hidden />
          <h2 className="text-sm font-semibold text-ink">Lead dump</h2>
        </div>
        <Button onClick={onHandOut} disabled={inDump.open === 0}>
          <Send className="h-3.5 w-3.5" aria-hidden /> Hand out
        </Button>
      </div>
      <div className="grid gap-3 p-4 sm:grid-cols-3">
        <Tile title="In the dump now" big={n(inDump.total)}>
          {n(inDump.open)} open · {n(inDump.closed)} closed
          <br />
          All: {n(inDump.online)} online · {n(inDump.regular)} regular
          {inDump.other > 0 && ` · ${n(inDump.other)} not set`}
          <br />
          Open: {n(inDump.openOnline)} online · {n(inDump.openRegular)} regular
          {inDump.openOther > 0 && ` · ${n(inDump.openOther)} not set`}
        </Tile>
        <Tile title="Taken back from counsellors" big={n(takenBack.allTime)}>
          {n(takenBack.today)} today
        </Tile>
        <Tile title="Handed out to counsellors" big={n(handedOut.allTime)}>
          {n(handedOut.today)} today
        </Tile>
      </div>

      <div className="border-t border-line">
        <h3 className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-muted">
          What moved
        </h3>
        {log.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted">
            Nothing has been taken back or handed out yet.
          </p>
        ) : (
          <>
            {/* On a phone each entry is a small block, so nothing is cut off and nothing needs sideways scrolling. */}
            <ul className="max-h-96 divide-y divide-line overflow-y-auto sm:hidden">
              {log.map((l, i) => (
                <li key={i} className="px-4 py-3 text-sm">
                  <p className="font-medium text-ink">
                    {l.action === 'take_back' ? 'Taken back' : 'Handed out'} · {n(l.leads)}{' '}
                    {l.leads === 1 ? 'lead' : 'leads'}
                  </p>
                  <p className="text-xs text-muted">
                    {l.actorName ?? 'Someone'} · {fmtDateTime(l.at)}
                  </p>
                  {l.people.length > 0 && (
                    <p className="mt-1 break-words text-xs text-muted">
                      {l.people.map((p) => `${p.name} ${n(p.leads)}`).join(', ')}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <div className="hidden max-h-80 overflow-auto sm:block">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">When</th>
                    <th className="px-4 py-2 font-medium">Who</th>
                    <th className="px-4 py-2 font-medium">What</th>
                    <th className="px-4 py-2 text-right font-medium">Leads</th>
                    <th className="px-4 py-2 font-medium">From / to</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {log.map((l, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-4 py-2 text-muted">
                        {fmtDateTime(l.at)}
                      </td>
                      <td className="px-4 py-2 text-ink">{l.actorName ?? 'Someone'}</td>
                      <td className="px-4 py-2">
                        {l.action === 'take_back' ? 'Taken back' : 'Handed out'}
                      </td>
                      <td className="tabular px-4 py-2 text-right">{n(l.leads)}</td>
                      <td className="px-4 py-2 text-muted">
                        {l.people.length === 0
                          ? '—'
                          : l.people.map((p) => `${p.name} ${n(p.leads)}`).join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className="px-4 pb-3 text-xs text-subtle">
          Leads imported straight into a Super Admin&apos;s name are in the dump but are not counted
          as taken back.
        </p>
      </div>
    </Card>
  );
}
