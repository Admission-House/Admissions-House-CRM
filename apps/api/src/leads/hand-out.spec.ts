import { dealOut, mergeRuns, type DumpRun } from './hand-out.js';

const ids = (n: number) => Array.from({ length: n }, (_v, i) => `l${i + 1}`);
const people = (n: number) => Array.from({ length: n }, (_v, i) => ({ id: `p${i + 1}` }));
const sizes = (m: Map<string, string[]>) => [...m.values()].map((v) => v.length);

describe('dealOut', () => {
  it('gives each person the full amount when there are enough leads', () => {
    expect(sizes(dealOut(ids(500), people(3), 100))).toEqual([100, 100, 100]);
  });

  it('leaves the rest of the leads undealt, and gives the oldest ones first', () => {
    const m = dealOut(ids(500), people(3), 100);
    const given = new Set([...m.values()].flat());
    expect(given.size).toBe(300);
    expect(given.has('l1')).toBe(true);
    expect(given.has('l300')).toBe(true);
    expect(given.has('l301')).toBe(false);
  });

  it('shares evenly, give or take one, when there are not enough for everyone', () => {
    expect(sizes(dealOut(ids(250), people(3), 100))).toEqual([84, 83, 83]);
    expect(sizes(dealOut(ids(7), people(3), 100))).toEqual([3, 2, 2]);
  });

  it('never gives a person more than the amount asked for', () => {
    for (const n of [1, 10, 99, 100, 101, 299, 300, 301, 1000])
      for (const p of [1, 2, 3, 7])
        expect(Math.max(...sizes(dealOut(ids(n), people(p), 100)))).toBeLessThanOrEqual(100);
  });

  it('gives every lead to exactly one person and none twice', () => {
    const m = dealOut(ids(250), people(3), 100);
    const all = [...m.values()].flat();
    expect(all).toHaveLength(250);
    expect(new Set(all).size).toBe(250);
  });

  it('deals nothing when there are no leads, no people, or the amount is not a positive number', () => {
    expect(sizes(dealOut([], people(3), 100))).toEqual([0, 0, 0]);
    expect(dealOut(ids(5), [], 100).size).toBe(0);
    expect(sizes(dealOut(ids(5), people(2), 0))).toEqual([0, 0]);
  });
});

describe('mergeRuns', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, 0) - min * 60_000);
  const run = (min: number, o: Partial<DumpRun> = {}): DumpRun => ({
    at: at(min),
    actorId: 'sa1',
    actorName: 'Sahil',
    action: 'take_back',
    leads: 2000,
    people: [
      { name: 'Asha', leads: 1500 },
      { name: 'Ravi', leads: 500 },
    ],
    ...o,
  });

  it('joins the runs of one big take-back into one line and adds up the people', () => {
    const lines = mergeRuns([
      run(0),
      run(1),
      run(2, { leads: 700, people: [{ name: 'Asha', leads: 700 }] }),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      leads: 4700,
      runs: 3,
      action: 'take_back',
      actorName: 'Sahil',
    });
    expect(lines[0]!.people).toEqual([
      { name: 'Asha', leads: 3700 },
      { name: 'Ravi', leads: 1000 },
    ]);
    expect(lines[0]!.at).toEqual(at(0)); // the line is dated by its newest run
  });

  it('keeps different actions, different people and runs far apart as separate lines', () => {
    const lines = mergeRuns([
      run(0, { action: 'hand_out' }),
      run(1),
      run(2, { actorId: 'sa2', actorName: 'Bhavesh' }),
      run(60),
    ]);
    expect(lines.map((l) => [l.action, l.actorName, l.leads])).toEqual([
      ['hand_out', 'Sahil', 2000],
      ['take_back', 'Sahil', 2000],
      ['take_back', 'Bhavesh', 2000],
      ['take_back', 'Sahil', 2000],
    ]);
  });

  it('does not change the runs it was given, and is empty for no runs', () => {
    const first = run(0);
    mergeRuns([first, run(1)]);
    expect(first.leads).toBe(2000);
    expect(first.people[0]!.leads).toBe(1500);
    expect(mergeRuns([])).toEqual([]);
  });
});
