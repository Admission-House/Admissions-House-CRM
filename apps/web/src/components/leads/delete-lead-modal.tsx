'use client';

import { useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { Modal } from '@/components/ui/modal';
import { api, errorText } from '@/lib/api';

/** Confirms taking one lead out of the CRM. There is deliberately no way to delete several at once. */
export function DeleteLeadModal({
  lead,
  onClose,
  onDeleted,
}: {
  lead: { id: string; name: string; leadNo: string | number };
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/leads/${lead.id}`, { method: 'DELETE' });
      onDeleted();
    } catch (e) {
      setError(errorText(e, 'Cannot reach the server.'));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Delete lead ${lead.leadNo}?`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-ink">
          <strong>{lead.name}</strong> will be removed from every list and its open follow-ups
          closed. It cannot be brought back from the screen.
        </p>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void remove()} loading={busy}>
            Delete lead
          </Button>
        </div>
      </div>
    </Modal>
  );
}
