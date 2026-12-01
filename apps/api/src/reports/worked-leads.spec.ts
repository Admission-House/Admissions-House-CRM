import { callText, groupByLead, toAction, totalsOf, type WorkedRow } from './worked-leads.js';

const row = (o: Partial<WorkedRow>): WorkedRow => ({
  leadId: 'l1',
  at: new Date('2026-12-01T05:00:00Z'),
  kind: 'activity',
  type: 'note',
  field: null,
  oldValue: null,
  newValue: null,
  remark: null,
  direction: null,
  outcome: null,
  durationSec: null,
  via: null,
  note: null,
  ...o,
});

describe('callText', () => {
  it('says who called, what came of it and for how long', () => {
    expect(
      callText({ direction: 'outgoing', outcome: 'connected', durationSec: 125, via: 'phone' }),
    ).toBe('Outgoing call connected, 2 min 5 s');
    expect(
      callText({ direction: 'incoming', outcome: 'missed', durationSec: null, via: 'phone' }),
    ).toBe('Incoming call missed');
  });

  it('does not give a talk time to a call that was not answered', () => {
    expect(
      callText({ direction: 'outgoing', outcome: 'not_picked', durationSec: 40, via: 'phone' }),
    ).toBe('Outgoing call not picked');
  });

  it('says when the result was written down by hand or the call was made in the CRM', () => {
    expect(
      callText({ direction: 'outgoing', outcome: 'busy', durationSec: 0, via: 'manual' }),
    ).toBe('Outgoing call busy (written down by hand)');
    expect(
      callText({ direction: 'outgoing', outcome: 'connected', durationSec: 60, via: 'app' }),
    ).toBe('Outgoing call connected, 1 min 0 s (in the CRM)');
  });
});

describe('toAction', () => {
  it('keeps a status change as the history records it', () => {
    expect(
      toAction(
        row({
          type: 'status_change',
          field: 'status',
          oldValue: 'New',
          newValue: 'Contacted',
          remark: 'Spoke',
        }),
      ),
    ).toMatchObject({
      type: 'status_change',
      oldValue: 'New',
      newValue: 'Contacted',
      remark: 'Spoke',
    });
  });

  it('writes a finished follow-up with its note', () => {
    expect(
      toAction(row({ kind: 'followup_done', type: null, note: 'call after 5' })),
    ).toMatchObject({
      type: 'followup',
      field: 'done',
      remark: 'Follow-up completed: call after 5',
    });
    expect(toAction(row({ kind: 'followup_done', type: null })).remark).toBe('Follow-up completed');
  });
});

describe('groupByLead and totalsOf', () => {
  const known = new Map([
    [
      'l1',
      {
        id: 'l1',
        leadNo: '101',
        name: 'Asha',
        status: 'Contacted',
        assignedTo: 'Ravi',
        removed: false,
      },
    ],
    [
      'l2',
      { id: 'l2', leadNo: '102', name: 'Bela', status: 'New', assignedTo: null, removed: false },
    ],
    [
      'l3',
      {
        id: 'l3',
        leadNo: '103',
        name: 'Removed lead',
        status: null,
        assignedTo: null,
        removed: true,
      },
    ],
  ]);
  const rows = [
    row({
      leadId: 'l1',
      at: new Date('2026-12-01T04:00:00Z'),
      kind: 'call',
      type: null,
      direction: 'outgoing',
      outcome: 'connected',
      durationSec: 60,
      via: 'phone',
    }),
    row({
      leadId: 'l1',
      at: new Date('2026-12-01T04:05:00Z'),
      type: 'status_change',
      field: 'status',
      oldValue: 'New',
      newValue: 'Contacted',
    }),
    row({
      leadId: 'l2',
      at: new Date('2026-12-01T06:00:00Z'),
      type: 'note',
      remark: 'Will call back',
    }),
    row({ leadId: 'l1', at: new Date('2026-12-01T03:00:00Z'), kind: 'followup_done', type: null }),
    row({
      leadId: null,
      at: new Date('2026-12-01T07:00:00Z'),
      kind: 'call',
      type: null,
      direction: 'incoming',
      outcome: 'missed',
    }),
    row({ leadId: 'gone', at: new Date('2026-12-01T02:00:00Z'), type: 'note', remark: 'old' }),
  ];

  it("puts each lead's actions in the order they happened and the latest-worked lead first", () => {
    const g = groupByLead(rows, known);
    expect(g.leads.map((l) => l.id)).toEqual(['l2', 'l1', 'gone']);
    expect(g.leads[1]!.actions.map((a) => a.type)).toEqual(['followup', 'call', 'status_change']);
  });

  it('keeps calls with no lead apart and names a lead that was removed', () => {
    const g = groupByLead(rows, known);
    expect(g.withoutLead).toHaveLength(1);
    // one that is no longer in the table at all, and one that is deleted but still has its number
    expect(g.leads.find((l) => l.id === 'gone')).toMatchObject({
      name: 'Removed lead',
      leadNo: '',
      removed: true,
    });
    const deleted = groupByLead([row({ leadId: 'l3', type: 'note', remark: 'x' })], known).leads[0];
    expect(deleted).toMatchObject({ leadNo: '103', name: 'Removed lead', removed: true });
    expect(g.leads[1]).toMatchObject({ removed: false });
    expect(g.leads[1]).toMatchObject({
      leadNo: '101',
      name: 'Asha',
      status: 'Contacted',
      assignedTo: 'Ravi',
    });
  });

  it('counts the same things the reports count, so the list adds up to the table', () => {
    expect(totalsOf(rows, 3)).toEqual({
      leads: 3,
      calls: 2,
      statusChanges: 1,
      followUpsDone: 1,
      other: 2,
    });
  });

  it('is empty for no rows', () => {
    expect(groupByLead([], new Map())).toEqual({ leads: [], withoutLead: [] });
  });
});
