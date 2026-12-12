'use client';

import { useEffect, useState } from 'react';
import { Button, Notice, Spinner } from '@/components/ui';
import { Modal } from '@/components/ui/modal';
import { api, errorText } from '@/lib/api';

interface Preview {
  total: number;
  from: { id: string; name: string; leads: number }[];
  unassigned: number;
  alreadyYours: number;
}

interface Run {
  moved: number;
  remaining: number;
}

/** Above this many leads the person must tick a box to say they mean it. */
const CONFIRM_ABOVE = 100;

/**
 * Takes leads back from the counsellors who hold them and puts them in the caller's name: the lead dump. Nothing is
 * deleted, and the leads can be handed out again later. It works on the leads ticked on the page, or on every lead that
 * matches the filters of the list (any number: the server counts them, a few thousand at a time).
 */
export function TakeBackModal({
  ids,
  filter,
  onClose,
  onDone,
}: {
  /** The leads ticked on the page. */
  ids: string[];
  /** The filters of the list as they are now, as the API takes them. */
  filter: Record<string, string>;
  onClose: () => void;
  onDone: (moved: number) => void;
}) {
  const [mode, setMode] = useState<'ticked' | 'filter'>(ids.length > 0 ? 'ticked' : 'filter');
  const [counted, setCounted] = useState<{ key: string; preview?: Preview; error?: string } | null>(
    null,
  );
  const [runError, setRunError] = useState<string | null>(null);
  const [sureFor, setSureFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [progress, setProgress] = useState(0);

  const body = mode === 'ticked' ? { leadIds: ids } : { filter };
  const bodyKey = JSON.stringify(body);
  // The people left unticked in the list below; the choice belongs to the leads it was made for.
  const [skipped, setSkipped] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const skip = skipped.key === bodyKey ? skipped.ids : [];

  // The count belongs to the choice it was made for: pick another choice and the old count is not shown while the new one loads.
  useEffect(() => {
    let live = true;
    api<Preview>('/leads/take-back/preview', { method: 'POST', body: JSON.parse(bodyKey) })
      .then((p) => live && setCounted({ key: bodyKey, preview: p }))
      .catch(
        (e: unknown) =>
          live && setCounted({ key: bodyKey, error: errorText(e, 'Could not count the leads.') }),
      );
    return () => {
      live = false;
    };
  }, [bodyKey]);
  const now = counted?.key === bodyKey ? counted : null;
  const preview = now?.preview ?? null;
  const error = runError ?? now?.error ?? null;
  // Everyone ticked = no limit (unassigned leads come too); otherwise only the ticked people's leads.
  const people = preview?.from ?? [];
  const limited = skip.length > 0;
  const chosen = people.filter((p) => !skip.includes(p.id));
  const sureKey = `${bodyKey}|${skip.join(',')}`;
  const sure = sureFor === sureKey;
  const runBody = limited ? { ...body, fromUserIds: chosen.map((p) => p.id) } : body;

  function toggle(id: string, on: boolean) {
    setSkipped({ key: bodyKey, ids: on ? skip.filter((x) => x !== id) : [...skip, id] });
  }

  async function run() {
    setBusy(true);
    setRunError(null);
    setProgress(0);
    let moved = 0;
    try {
      // Each call takes a few thousand; the answer says how many are left, so ask again until none are.
      for (let i = 0; i < 200; i++) {
        const r = await api<Run>('/leads/take-back', { method: 'POST', body: runBody });
        moved += r.moved;
        setProgress(moved);
        if (r.remaining === 0 || r.moved === 0) break;
      }
      setDone(moved);
    } catch (e) {
      // What was already taken stays taken; say so, so nobody wonders what state the leads are in.
      setRunError(
        `${errorText(e, 'Taking the leads back stopped.')}${moved > 0 ? ` ${moved.toLocaleString('en-IN')} leads had already been taken back and stay in your name.` : ''}`,
      );
      if (moved > 0) setDone(moved);
    } finally {
      setBusy(false);
    }
  }

  const total = limited ? chosen.reduce((n, p) => n + p.leads, 0) : (preview?.total ?? 0);
  const needsSure = total > CONFIRM_ABOVE;

  return (
    <Modal
      title="Take leads back"
      onClose={busy ? () => undefined : () => (done !== null ? onDone(done) : onClose())}
    >
      <div className="space-y-4 p-6">
        {done !== null ? (
          <>
            <Notice tone={error ? 'warn' : 'ok'}>
              {done.toLocaleString('en-IN')} {done === 1 ? 'lead is' : 'leads are'} now in your
              name, in the lead dump. They keep their history and can be handed out again.
            </Notice>
            {error && <Notice tone="bad">{error}</Notice>}
            <div className="flex justify-end">
              <Button onClick={() => onDone(done)}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">
              The leads move to you and wait in the lead dump. Nothing is deleted, each lead keeps
              its notes and history, and the counsellors are told how many were taken.
            </p>

            {ids.length > 0 && (
              <fieldset className="space-y-2" disabled={busy}>
                <legend className="sr-only">Which leads</legend>
                {(
                  [
                    [
                      'ticked',
                      ids.length === 1
                        ? 'The 1 lead I ticked'
                        : `The ${ids.length.toLocaleString('en-IN')} leads I ticked`,
                    ],
                    [
                      'filter',
                      filter.queue === 'open'
                        ? 'Every open lead the filters on this page match (closed leads are not taken)'
                        : 'Every lead the filters on this page match',
                    ],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="which"
                      checked={mode === key}
                      onChange={() => setMode(key)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}

            {error && <Notice tone="bad">{error}</Notice>}
            {!preview && !error && <Spinner label="Counting the leads" />}
            {preview && (
              <div className="rounded-xl border border-line p-4">
                <p className="text-sm text-ink">
                  <strong className="text-lg">{total.toLocaleString('en-IN')}</strong>{' '}
                  {total === 1 ? 'lead' : 'leads'} will be taken back
                  {preview.alreadyYours > 0 &&
                    ` (${preview.alreadyYours.toLocaleString('en-IN')} already in your name ${preview.alreadyYours === 1 ? 'is' : 'are'} left as ${preview.alreadyYours === 1 ? 'it is' : 'they are'})`}
                  .
                </p>
                {(preview.from.length > 0 || preview.unassigned > 0) && (
                  <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-sm">
                    {preview.from.map((p) => (
                      <li key={p.id} className="flex justify-between gap-4 text-muted">
                        <label className="flex items-center gap-2 text-ink">
                          <input
                            type="checkbox"
                            checked={!skip.includes(p.id)}
                            disabled={busy}
                            onChange={(e) => toggle(p.id, e.target.checked)}
                          />
                          {p.name}
                        </label>
                        <span className="tabular">{p.leads.toLocaleString('en-IN')}</span>
                      </li>
                    ))}
                    {preview.unassigned > 0 && (
                      <li
                        className={`flex justify-between gap-4 text-muted ${limited ? 'line-through' : ''}`}
                        title={limited ? 'Not taken when only some people are chosen' : undefined}
                      >
                        <span>Not assigned to anyone</span>
                        <span className="tabular">
                          {preview.unassigned.toLocaleString('en-IN')}
                        </span>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            )}

            {preview && needsSure && (
              <label className="flex items-start gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={sure}
                  disabled={busy}
                  onChange={(e) => setSureFor(e.target.checked ? sureKey : null)}
                />
                Yes, take back all {total.toLocaleString('en-IN')} leads.
              </label>
            )}

            {busy && (
              <p role="status" className="text-sm text-muted">
                Taken back so far: {progress.toLocaleString('en-IN')}. Keep this page open until it
                finishes.
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                onClick={() => void run()}
                loading={busy}
                disabled={!preview || total === 0 || (needsSure && !sure)}
              >
                Take back {total > 0 ? total.toLocaleString('en-IN') : ''}{' '}
                {total === 1 ? 'lead' : 'leads'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
