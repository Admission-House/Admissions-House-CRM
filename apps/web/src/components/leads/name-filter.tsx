'use client';

import { X } from 'lucide-react';
import { useCallback } from 'react';
import { SearchSelect } from '@/components/ui/search-select';
import { api } from '@/lib/api';

/** The chosen names travel in the address and to the server as one text, separated by "|". */
const split = (value: string): string[] => value.split('|').filter(Boolean);
const MAX_CHOSEN = 30;

/**
 * Picks the courses or regions to show, one after another, from the names found on the leads. Typing searches them all.
 * What is chosen is listed by ChosenNames.
 */
export function NameFilter({
  field,
  label,
  value,
  onChange,
}: {
  field: 'course' | 'region';
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const load = useCallback(
    async (q: string, signal: AbortSignal) => {
      const r = await api<{ items: string[]; more: boolean }>('/leads/filter-values', {
        query: { field, q },
        signal,
      });
      const chosen = new Set(split(value).map((v) => v.toLowerCase()));
      return r.items
        .filter((name) => !chosen.has(name.toLowerCase()))
        .map((name) => ({ id: name, label: name }));
    },
    [field, value],
  );
  const count = split(value).length;
  return (
    <div role="group" aria-label={`Filter by ${label}`}>
      <SearchSelect
        value={null}
        onChange={(o) => {
          if (o && count < MAX_CHOSEN) onChange([...split(value), o.id].join('|'));
        }}
        load={load}
        placeholder={count ? `${count} ${label}${count > 1 ? 's' : ''}` : `Any ${label}`}
      />
    </div>
  );
}

/** The chosen courses and regions, each with a button that takes it off. */
export function ChosenNames({
  course,
  region,
  onChange,
}: {
  course: string;
  region: string;
  onChange: (patch: { course?: string; region?: string }) => void;
}) {
  const chosen = (
    [
      ['course', 'Course', course],
      ['region', 'Region', region],
    ] as const
  ).flatMap(([field, label, value]) =>
    split(value).map((name) => ({ field, label, name, value })),
  );
  if (chosen.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2 border-t border-line p-3" aria-label="Chosen filters">
      {chosen.map(({ field, label, name, value }) => (
        <li
          key={`${field}:${name}`}
          className="flex max-w-full items-center gap-1 rounded-full border border-line bg-head py-0.5 pl-3 pr-1 text-xs"
        >
          <span className="truncate">
            {label}: {name}
          </span>
          <button
            type="button"
            aria-label={`Remove ${label} ${name}`}
            onClick={() =>
              onChange({ [field]: split(value).filter((v) => v !== name).join('|') })
            }
            className="grid h-5 w-5 place-items-center rounded-full text-subtle hover:text-ink"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
