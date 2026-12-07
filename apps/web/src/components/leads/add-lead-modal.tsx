'use client';

import { useCallback, useState } from 'react';
import { Button, Field, Input, Notice, Select, Textarea } from '@/components/ui';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { toLocalValue } from '@/lib/date-picker';
import { Modal } from '@/components/ui/modal';
import { LocationPicker, type Place } from '@/components/ui/location-picker';
import { SearchSelect, type SearchOption } from '@/components/ui/search-select';
import { api, ApiError, asApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Page, SourceOption, UserOption } from '@/lib/types';
import { manualName, sameCollege } from '@/lib/university';

interface CollegeItem {
  id: string;
  name: string;
  location: { id: string; name: string; state: string | null } | null;
}

const today = () => new Date().toLocaleDateString('en-CA');

/**
 * Adds a lead by hand: who they are, the course and place they are looking at, the university they
 * liked (it goes straight onto the recommended list), and when to call back. Every list in the form
 * comes from the API.
 */
export function AddLeadModal({
  sources,
  people,
  onClose,
  onCreated,
}: {
  sources: SourceOption[];
  people: UserOption[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { can } = useAuth();
  const [form, setForm] = useState({
    name: '',
    phone: '',
    email: '',
    sourceId: '',
    studyMode: '',
    intent: '',
    expectedClosureOn: '',
    followUpAt: '',
    followUpNote: '',
    assignTo: '',
    note: '',
  });
  const [place, setPlace] = useState<Place[]>([]);
  const [course, setCourse] = useState<SearchOption | null>(null);
  const [college, setCollege] = useState<SearchOption | null>(null);
  /** A university typed by hand because it is not in the list; null while the list is being used. */
  const [typedCollege, setTypedCollege] = useState<string | null>(null);
  const [placeText, setPlaceText] = useState('');
  /** The lead is saved but its university is not: say so instead of moving on. */
  const [unsaved, setUnsaved] = useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const on =
    (k: keyof typeof form) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));
  const existingId = (error?.details?.existing as { id?: string } | undefined)?.id;
  const fe = (n: string) => error?.fieldErrors.find((f) => f.field === n)?.message;

  const canRead = can('master.read');
  const canAddCollege = can('master.manage') || can('master.create');
  // Both lists are searched on the server as the person types, so none is cut short however long it gets.
  const loadCourses = useCallback(
    async (q: string, signal: AbortSignal): Promise<SearchOption[]> => {
      if (!canRead) return [];
      const r = await api<Page<{ id: string; name: string; level: string }>>('/courses', {
        query: { limit: 100, ...(q && { q }) },
        signal,
      });
      return r.items.map((c) => ({ id: c.id, label: c.name, note: c.level }));
    },
    [canRead],
  );
  // The universities that offer what the student asked for: online ones when the study mode is online.
  const courseId = course?.id;
  const placeId = place[0]?.id;
  const loadColleges = useCallback(
    async (q: string, signal: AbortSignal): Promise<SearchOption[]> => {
      if (!canRead) return [];
      const find = (locationId?: string) =>
        api<Page<CollegeItem>>('/colleges', {
          query: {
            limit: 100,
            ...(q && { q }),
            courseId,
            ...(courseId && { includeUnlisted: 'true' }),
            locationId,
            mode: form.studyMode || undefined,
          },
          signal,
        });
      let { items } = await find(placeId);
      // Nothing in the city searched in: show the matches elsewhere, marked as such, rather than an empty list.
      const elsewhere = !!placeId && items.length === 0;
      if (elsewhere) ({ items } = await find());
      return items.map((c) => ({
        id: c.id,
        label: c.location ? `${c.name}, ${c.location.name}` : c.name,
        ...(elsewhere && { note: c.location ? 'Other city' : 'City not set' }),
      }));
    },
    [canRead, courseId, placeId, form.studyMode],
  );

  /**
   * The id of the university typed by hand: the one in the list with that name, or else a new one. No city is
   * given to a new one: where the student is searching is not necessarily where the university is.
   */
  async function collegeNamed(name: string): Promise<string> {
    const r = await api<Page<CollegeItem>>('/colleges', {
      query: { q: name.slice(0, 80), limit: 100 },
    });
    const found = sameCollege(r.items, name, placeId);
    if (found) return found.id;
    try {
      const added = await api<{ id: string }>('/colleges', { method: 'POST', body: { name } });
      return added.id;
    } catch (err) {
      const existing = err instanceof ApiError ? err.details?.existingId : undefined;
      if (typeof existing === 'string') return existing;
      throw err;
    }
  }

  async function submit(e: React.FormEvent, anyway = false) {
    e.preventDefault();
    if (placeText && !place[0]) {
      // The picker says which box; this says why nothing was saved.
      const message = 'Choose the location from the list, or clear the box.';
      setError(new ApiError(0, 'LOCATION_NOT_CHOSEN', message));
      document.getElementById('l')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        phone: form.phone.trim(),
        sourceId: form.sourceId,
      };
      if (form.email.trim()) body.email = form.email.trim();
      if (form.studyMode) body.studyMode = form.studyMode;
      if (form.intent) body.intent = form.intent;
      if (course) body.interestedCourseId = course.id;
      if (place[0]) body.interestedLocationId = place[0].id;
      if (form.expectedClosureOn) body.expectedClosureOn = form.expectedClosureOn;
      if (form.followUpAt)
        body.followUp = {
          dueAt: new Date(form.followUpAt).toISOString(),
          ...(form.followUpNote.trim() && { note: form.followUpNote.trim() }),
        };
      if (form.note.trim()) body.note = form.note.trim();
      if (can('lead.assign') && form.assignTo)
        body.assignTo = form.assignTo === 'none' ? null : form.assignTo;
      if (anyway) body.allowUnavailable = true;
      const created = await api<{ id: string }>('/leads', { method: 'POST', body });
      // The university the student liked becomes the first recommendation. The lead is saved either way.
      const typed = manualName(typedCollege);
      if ((college || typed) && can('shortlist.manage')) {
        try {
          const collegeId = typed ? await collegeNamed(typed) : college!.id;
          await api(`/leads/${created.id}/recommendations`, {
            method: 'POST',
            body: { collegeId },
          });
        } catch (err) {
          setUnsaved({
            id: created.id,
            reason: asApiError(err, 'Cannot reach the server.').message,
          });
          setBusy(false);
          return;
        }
      }
      onCreated(created.id);
    } catch (err) {
      setError(asApiError(err, 'Cannot reach the server.'));
      setBusy(false);
    }
  }

  if (unsaved)
    return (
      <Modal title="Add a lead" onClose={() => onCreated(unsaved.id)} width="max-w-2xl">
        <Notice tone="bad">
          The lead is saved, but the university was not added to it: {unsaved.reason}
        </Notice>
        <p className="mt-3 text-sm text-muted">
          Open the lead and add the university from the Recommended tab.
        </p>
        <div className="mt-5 flex justify-end">
          <Button onClick={() => onCreated(unsaved.id)}>Open the lead</Button>
        </div>
      </Modal>
    );

  return (
    <Modal title="Add a lead" onClose={onClose} width="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        {error && (
          <Notice tone="bad">
            {error.message}
            {error.code === 'ASSIGNEE_UNAVAILABLE' && (
              <>
                {' '}
                <button
                  type="button"
                  className="font-semibold underline"
                  onClick={(e) => void submit(e, true)}
                >
                  Add and assign anyway
                </button>
              </>
            )}
            {error.code === 'DUPLICATE_LEAD' && existingId && (
              <>
                {' '}
                <a className="font-semibold underline" href={`/leads/${existingId}`}>
                  Open the existing lead
                </a>
              </>
            )}
          </Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="n" required error={fe('name')}>
            <Input id="n" value={form.name} onChange={on('name')} required minLength={2} />
          </Field>
          <Field label="Mobile number" htmlFor="p" required error={fe('phone')}>
            <Input
              id="p"
              inputMode="tel"
              value={form.phone}
              onChange={on('phone')}
              placeholder="98765 43210"
              required
            />
          </Field>
          <Field label="Email (optional)" htmlFor="e" error={fe('email')}>
            <Input id="e" type="email" value={form.email} onChange={on('email')} />
          </Field>
          <Field label="Source" htmlFor="s" required error={fe('sourceId')}>
            <Select id="s" value={form.sourceId} onChange={on('sourceId')} required>
              <option value="">Choose a source</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <p className="border-t border-line pt-4 text-xs font-semibold uppercase tracking-wide text-muted">
          What the student is looking for
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Study mode"
            htmlFor="m"
            hint="Online shows only the universities that offer online courses"
          >
            <Select
              id="m"
              value={form.studyMode}
              onChange={(e) => {
                setForm((f) => ({ ...f, studyMode: e.target.value }));
                setCollege(null);
              }}
            >
              <option value="">Not sure yet</option>
              <option value="online">Online</option>
              <option value="regular">Regular</option>
            </Select>
          </Field>
          <Field label="Course" htmlFor="c" error={fe('interestedCourseId')}>
            <SearchSelect
              id="c"
              value={course}
              onChange={(c) => {
                setCourse(c);
                setCollege(null);
              }}
              load={loadCourses}
              placeholder="Type a course, e.g. MBA"
              emptyText="No course matches"
            />
          </Field>
          <Field
            label="Location the student is searching in"
            htmlFor="l"
            error={fe('interestedLocationId')}
          >
            <LocationPicker
              id="l"
              value={place}
              onChange={(p) => {
                setPlace(p);
                setCollege(null);
              }}
              onPendingText={setPlaceText}
            />
          </Field>
          <Field
            label="University"
            htmlFor="u"
            hint={
              typedCollege === null
                ? 'Added to the lead as recommended'
                : 'A new name is saved to the university list, so it can be chosen next time'
            }
          >
            {typedCollege === null ? (
              <SearchSelect
                id="u"
                value={college}
                onChange={setCollege}
                load={loadColleges}
                disabled={!can('shortlist.manage')}
                placeholder="Type a university name"
                emptyText="No university matches."
                other={
                  canAddCollege
                    ? {
                        label: '+ Others (type university name)',
                        onChoose: (typed) => {
                          setCollege(null);
                          setTypedCollege(/^others?$/i.test(typed) ? '' : typed);
                        },
                      }
                    : undefined
                }
              />
            ) : (
              <>
                <Input
                  id="u"
                  value={typedCollege}
                  onChange={(e) => setTypedCollege(e.target.value)}
                  placeholder="University name"
                  minLength={2}
                  maxLength={150}
                  autoFocus
                />
                <button
                  type="button"
                  className="mt-1 text-xs font-semibold text-brand underline"
                  onClick={() => setTypedCollege(null)}
                >
                  Choose from the list instead
                </button>
              </>
            )}
          </Field>
        </div>

        <p className="border-t border-line pt-4 text-xs font-semibold uppercase tracking-wide text-muted">
          Follow-up
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Intent" htmlFor="i">
            <Select id="i" value={form.intent} onChange={on('intent')}>
              <option value="">Not set</option>
              <option value="hot">Hot</option>
              <option value="warm">Warm</option>
              <option value="cold">Cold</option>
            </Select>
          </Field>
          <Field label="Expected closure date" htmlFor="x" error={fe('expectedClosureOn')}>
            <Input
              id="x"
              type="date"
              min={today()}
              value={form.expectedClosureOn}
              onChange={on('expectedClosureOn')}
            />
          </Field>
          <Field
            label="Call back on"
            htmlFor="f"
            hint="Date and time of the next follow-up"
            error={fe('followUp.dueAt')}
          >
            <DateTimePicker
              id="f"
              min={toLocalValue(new Date())}
              value={form.followUpAt}
              onChange={(v) => setForm((f) => ({ ...f, followUpAt: v }))}
            />
          </Field>
          <Field label="What to talk about" htmlFor="fn">
            <Input
              id="fn"
              value={form.followUpNote}
              onChange={on('followUpNote')}
              maxLength={500}
              disabled={!form.followUpAt}
            />
          </Field>
        </div>

        {can('lead.assign') && (
          <Field
            label="Assign to"
            htmlFor="a"
            hint="Leave as it is to give it to the next counsellor in line."
          >
            <Select id="a" value={form.assignTo} onChange={on('assignTo')}>
              <option value="">Next in line</option>
              <option value="none">Leave unassigned</option>
              {people.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Remarks (optional)" htmlFor="t">
          <Textarea id="t" value={form.note} onChange={on('note')} maxLength={2000} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Add lead
          </Button>
        </div>
      </form>
    </Modal>
  );
}
