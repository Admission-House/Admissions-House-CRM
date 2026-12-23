'use client';

import { useState } from 'react';
import { Button, Field, Input, Notice } from '@/components/ui';
import { Modal } from '@/components/ui/modal';
import { api, errorText } from '@/lib/api';

/** Confirms deleting the ticked leads. The word has to be typed: one stray click must not remove a page of leads. */
export function DeleteLeadsModal({
  ids,
  onClose,
  onDeleted,
}: {
  ids: string[];
  onClose: () => void;
  onDeleted: (count: number) => void;
}) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = ids.length === 1 ? '1 lead' : `${ids.length} leads`;

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ deleted: number }>('/leads/bulk/delete', {
        method: 'POST',
        body: { leadIds: ids },
      });
      onDeleted(r.deleted);
    } catch (e) {
      setError(errorText(e, 'Cannot reach the server.'));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Delete ${count}?`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed === 'DELETE') void remove();
        }}
      >
        <p className="text-sm text-ink">
          <strong>{count}</strong> you ticked will be removed from every list and their open
          follow-ups closed. They cannot be brought back from the screen.
        </p>
        {error && <Notice tone="bad">{error}</Notice>}
        <Field label="Type DELETE to confirm" htmlFor="del-word">
          <Input
            id="del-word"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={typed !== 'DELETE'} loading={busy}>
            Delete {count}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
