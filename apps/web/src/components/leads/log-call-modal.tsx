'use client';

import { PhoneCall } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Button, Field, Input, Notice, cx } from '@/components/ui';
import { CopyButton } from '@/components/ui/copy-button';
import { Modal } from '@/components/ui/modal';
import { api, errorText } from '@/lib/api';
import { fmtPhone } from '@/lib/format';

type Direction = 'outgoing' | 'incoming';
type Outcome = 'connected' | 'not_picked' | 'busy' | 'failed' | 'missed';

const CHOICES: Record<Direction, { key: Outcome; label: string }[]> = {
  outgoing: [
    { key: 'connected', label: 'Connected' },
    { key: 'not_picked', label: 'Not picked' },
    { key: 'busy', label: 'Busy' },
    { key: 'failed', label: 'Switched off / not reachable' },
  ],
  incoming: [
    { key: 'connected', label: 'I answered' },
    { key: 'missed', label: 'I missed it' },
  ],
};

/** The number to dial from a phone: +91... so the dialer never guesses the country. */
export const telHref = (phone: string) => `tel:+${phone.replace(/\D/g, '')}`;

/** Counts the call the moment the Call button is pressed. The result can be written down afterwards. */
export const recordDial = (leadId: string) =>
  api(`/leads/${leadId}/calls/dial`, { method: 'POST', body: {} });

/**
 * "How did the call go?" for a call made from the counsellor's own mobile. The CRM cannot see such a call, so the
 * counsellor writes the result down; it is then counted in Calls today, Missed calls, the Calls page and reports.
 */
export function LogCallModal({
  leadId,
  leadName,
  phone,
  onClose,
  onSaved,
}: {
  leadId: string;
  leadName: string;
  phone: string;
  onClose: () => void;
  onSaved: (text: string) => void;
}) {
  const [direction, setDirection] = useState<Direction>('outgoing');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!outcome) {
      setError('Choose what happened on the call.');
      return;
    }
    const m = minutes.trim() === '' ? 0 : Number(minutes);
    if (outcome === 'connected' && (!Number.isInteger(m) || m < 0 || m > 300)) {
      setError('Talk time is whole minutes, from 0 to 300.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${leadId}/calls/log`, {
        method: 'POST',
        body: { direction, outcome, ...(outcome === 'connected' && { minutes: m }) },
      });
      onSaved('Call saved. Now update the lead in Dispose lead.');
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  // On a computer there is no dialer: a QR code of the number lets the counsellor scan it with their phone and call.
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(telHref(phone), { margin: 1, width: 160 }).then((url) => {
      if (live) setQr(url);
    });
    return () => {
      live = false;
    };
  }, [phone]);

  return (
    <Modal title="How did the call go?" onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-md border border-line bg-head px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{leadName}</p>
            <p className="inline-flex items-center gap-0.5">
              <span className="tabular select-all text-base font-semibold text-ink">
                {fmtPhone(phone)}
              </span>
              <CopyButton
                value={phone.length === 12 && phone.startsWith('91') ? phone.slice(2) : phone}
                label="phone number"
              />
            </p>
          </div>
          <a
            href={telHref(phone)}
            onClick={() => {
              recordDial(leadId).catch((e) => setError(errorText(e)));
            }}
            className="inline-flex h-9 shrink-0 items-center gap-2 rounded-md bg-brand px-3 text-sm font-medium text-white hover:bg-brand-600"
          >
            <PhoneCall className="h-4 w-4" aria-hidden /> Dial
          </a>
        </div>
        {qr && (
          // Shown on a computer screen only: a phone dials with the button above.
          <div className="hidden items-center gap-4 rounded-md border border-line px-3 py-3 md:flex">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr}
              alt={`QR code to call ${fmtPhone(phone)}`}
              width={112}
              height={112}
              className="shrink-0 rounded"
            />
            <p className="text-sm text-muted">
              On a computer? Scan this with your phone&apos;s camera: the dialer opens with the
              number. After the call, save the result below.
            </p>
          </div>
        )}

        <div
          role="radiogroup"
          aria-label="Who called"
          className="grid grid-cols-2 gap-1 rounded-md bg-head p-1"
        >
          {(['outgoing', 'incoming'] as const).map((d) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={direction === d}
              onClick={() => {
                setDirection(d);
                setOutcome(null);
              }}
              className={cx(
                'rounded px-3 py-1.5 text-sm font-medium',
                direction === d ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink',
              )}
            >
              {d === 'outgoing' ? 'I called the student' : 'The student called me'}
            </button>
          ))}
        </div>

        <div role="radiogroup" aria-label="What happened" className="flex flex-wrap gap-2">
          {CHOICES[direction].map((c) => (
            <button
              key={c.key}
              type="button"
              role="radio"
              aria-checked={outcome === c.key}
              onClick={() => setOutcome(c.key)}
              className={cx(
                'rounded-full border px-3 py-1.5 text-sm font-medium',
                outcome === c.key
                  ? 'border-brand bg-mint-soft text-brand'
                  : 'border-line text-ink hover:bg-head',
              )}
            >
              {c.label}
            </button>
          ))}
        </div>

        {outcome === 'connected' && (
          <Field
            label="Talk time (minutes)"
            htmlFor="talk"
            hint="Roughly is fine. 0 if it was less than a minute."
          >
            <Input
              id="talk"
              type="number"
              inputMode="numeric"
              min={0}
              max={300}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              className="w-32"
              placeholder="0"
            />
          </Field>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Not now
        </Button>
        <Button onClick={() => void save()} loading={busy}>
          Save call
        </Button>
      </div>
    </Modal>
  );
}
