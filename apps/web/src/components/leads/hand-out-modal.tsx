'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button, Field, Input, Notice, Select, Spinner } from '@/components/ui';
import { Modal } from '@/components/ui/modal';
import { api, errorText } from '@/lib/api';

interface Person {
  id: string;
  name: string;
  notReady: string | null;
  willGet: number;
}

interface Preview {
  perPerson: number;
  inDump: number;
  closedInDump: number;
  willHandOut: number;
  people: Person[];
}

interface Result {
  handedOut: number;
  left: number;
  to: { id: string; name: string; leads: number }[];
}

const WHY: Record<string, string> = {
  not_checked_in: 'has not checked in today',
  checked_out: 'has checked out for the day',
  on_leave: 'is on leave today',
  on_break: 'is on a break right now',
  auto_off: 'is taken off automatic leads',
};

/**
 * Hands the lead dump out: each counsellor who is working now gets the same number of leads (100 unless changed), from the
 * oldest. What is left stays in the dump for the next time, so pressing it again gives each one that many more.
 */
export function HandOutModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (handedOut: number) => void;
}) {
  const [perPerson, setPerPerson] = useState('100');
  const [studyMode, setStudyMode] = useState<'' | 'online' | 'regular' | 'none'>('');
  const [unticked, setUnticked] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const amount = Number(perPerson);
  const validAmount = Number.isInteger(amount) && amount >= 1 && amount <= 500;
  const base = useMemo(
    () => ({ perPerson: amount, ...(studyMode && { studyMode }) }),
    [amount, studyMode],
  );
  const baseKey = JSON.stringify(base);

  // The count for everyone who is ready. Changing the amount or the kind of course starts the choice of people again.
  const [all, setAll] = useState<{ key: string; preview?: Preview; error?: string } | null>(null);
  useEffect(() => {
    if (!validAmount) return;
    let live = true;
    api<Preview>('/leads/hand-out/preview', { method: 'POST', body: JSON.parse(baseKey) })
      .then((p) => live && setAll({ key: baseKey, preview: p }))
      .catch(
        (e: unknown) => live && setAll({ key: baseKey, error: errorText(e, 'Could not count.') }),
      );
    return () => {
      live = false;
    };
  }, [baseKey, validAmount]);
  const allNow = validAmount && all?.key === baseKey ? all : null;
  const everyone = allNow?.preview ?? null;
  const skip = unticked.key === baseKey ? unticked.ids : [];
  const readyIds = useMemo(
    () => (everyone?.people ?? []).filter((p) => !p.notReady).map((p) => p.id),
    [everyone],
  );
  const chosen = readyIds.filter((id) => !skip.includes(id));

  // With some people unticked the numbers are asked for again, for the people who are left.
  const chosenBody = JSON.stringify({ ...base, userIds: chosen });
  const [partial, setPartial] = useState<{ key: string; preview?: Preview } | null>(null);
  useEffect(() => {
    if (skip.length === 0 || chosen.length === 0) return;
    let live = true;
    api<Preview>('/leads/hand-out/preview', { method: 'POST', body: JSON.parse(chosenBody) })
      .then((p) => live && setPartial({ key: chosenBody, preview: p }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [chosenBody, skip.length, chosen.length]);
  const shown =
    skip.length === 0 ? everyone : partial?.key === chosenBody ? (partial.preview ?? null) : null;

  async function run() {
    setBusy(true);
    setRunError(null);
    try {
      const body = skip.length > 0 ? { ...base, userIds: chosen } : base;
      setResult(await api<Result>('/leads/hand-out', { method: 'POST', body }));
    } catch (e) {
      setRunError(errorText(e, 'Could not hand the leads out.'));
    } finally {
      setBusy(false);
    }
  }

  const willGet = shown?.willHandOut ?? 0;
  return (
    <Modal
      title="Hand out the lead dump"
      onClose={busy ? () => undefined : () => (result ? onDone(result.handedOut) : onClose())}
    >
      <div className="space-y-4 p-6">
        {result ? (
          <>
            <Notice tone="ok">
              {result.handedOut.toLocaleString('en-IN')}{' '}
              {result.handedOut === 1 ? 'lead was' : 'leads were'} handed out.{' '}
              {result.left.toLocaleString('en-IN')} {result.left === 1 ? 'lead is' : 'leads are'}{' '}
              still in the dump.
            </Notice>
            <ul className="space-y-1 text-sm">
              {result.to.map((p) => (
                <li key={p.id} className="flex justify-between gap-4">
                  <span className="text-ink">{p.name}</span>
                  <span className="tabular text-muted">{p.leads.toLocaleString('en-IN')}</span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button onClick={() => onDone(result.handedOut)}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">
              Each counsellor who is working now gets this many open leads from the dump, the oldest
              first. Press it again later to give each of them that many more.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Leads for each counsellor" htmlFor="ho-n" hint="From 1 to 500">
                <Input
                  id="ho-n"
                  type="number"
                  min={1}
                  max={500}
                  value={perPerson}
                  onChange={(e) => setPerPerson(e.target.value)}
                  disabled={busy}
                />
              </Field>
              <Field label="Course" htmlFor="ho-m">
                <Select
                  id="ho-m"
                  value={studyMode}
                  onChange={(e) => setStudyMode(e.target.value as typeof studyMode)}
                  disabled={busy}
                >
                  <option value="">Online and regular</option>
                  <option value="online">Online courses only</option>
                  <option value="regular">Regular only</option>
                  <option value="none">Not set only</option>
                </Select>
              </Field>
            </div>

            {!validAmount && <Notice tone="warn">Enter a whole number from 1 to 500.</Notice>}
            {validAmount && allNow?.error && <Notice tone="bad">{allNow.error}</Notice>}
            {validAmount && !allNow && <Spinner label="Counting" />}
            {runError && <Notice tone="bad">{runError}</Notice>}

            {everyone && (
              <div className="rounded-xl border border-line p-4">
                <p className="text-sm text-ink">
                  <strong className="text-lg">{everyone.inDump.toLocaleString('en-IN')}</strong>{' '}
                  open {everyone.inDump === 1 ? 'lead is' : 'leads are'} in the dump
                  {everyone.closedInDump > 0 &&
                    ` (${everyone.closedInDump.toLocaleString('en-IN')} closed ${everyone.closedInDump === 1 ? 'lead stays' : 'leads stay'} there)`}
                  .
                </p>
                <ul className="mt-3 max-h-64 space-y-1.5 overflow-y-auto text-sm">
                  {everyone.people.map((p) => {
                    const ready = !p.notReady;
                    const on = ready && !skip.includes(p.id);
                    const get = shown?.people.find((x) => x.id === p.id)?.willGet ?? 0;
                    return (
                      <li key={p.id} className="flex items-center justify-between gap-3">
                        <label
                          className={`flex items-center gap-2 ${ready ? 'text-ink' : 'text-subtle'}`}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={!ready || busy}
                            onChange={(e) =>
                              setUnticked({
                                key: baseKey,
                                ids: e.target.checked
                                  ? skip.filter((id) => id !== p.id)
                                  : [...skip, p.id],
                              })
                            }
                          />
                          {p.name}
                          {!ready && (
                            <span className="text-xs">({WHY[p.notReady!] ?? p.notReady})</span>
                          )}
                        </label>
                        <span className="tabular text-muted">
                          {on ? get.toLocaleString('en-IN') : '—'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {readyIds.length === 0 && (
                  <p className="mt-3 text-sm text-bad">
                    No counsellor is ready to take leads right now.
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                onClick={() => void run()}
                loading={busy}
                disabled={!validAmount || !shown || willGet === 0 || chosen.length === 0}
              >
                Hand out {willGet > 0 ? willGet.toLocaleString('en-IN') : ''}{' '}
                {willGet === 1 ? 'lead' : 'leads'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
