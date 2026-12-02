import { describe, expect, it } from 'vitest';
import { addMonths, dayTotals, firstName, fmtMinutes, greeting } from './format';

describe('fmtMinutes', () => {
  it('reads like a person would say it', () => {
    expect(fmtMinutes(0)).toBe('0 min');
    expect(fmtMinutes(45)).toBe('45 min');
    expect(fmtMinutes(60)).toBe('1 h');
    expect(fmtMinutes(75)).toBe('1 h 15 min');
    expect(fmtMinutes(719)).toBe('11 h 59 min');
  });

  it('never shows a negative or a fraction', () => {
    expect(fmtMinutes(-5)).toBe('0 min');
    expect(fmtMinutes(14.6)).toBe('15 min');
  });
});

describe('greeting', () => {
  const at = (h: number, m = 0) => new Date(2026, 10, 23, h, m);
  it("follows the time of day on the viewer's own clock", () => {
    expect(greeting(at(4))).toBe('Good morning');
    expect(greeting(at(9, 30))).toBe('Good morning');
    expect(greeting(at(11, 59))).toBe('Good morning');
    expect(greeting(at(12))).toBe('Good afternoon');
    expect(greeting(at(16, 59))).toBe('Good afternoon');
    expect(greeting(at(17))).toBe('Good evening');
    expect(greeting(at(23, 30))).toBe('Good evening');
    expect(greeting(at(2))).toBe('Good evening');
  });

  it('greets a person by their first name', () => {
    expect(firstName('Riya Sharma')).toBe('Riya');
    expect(firstName('  Khushi  ')).toBe('Khushi');
  });
});

describe('addMonths', () => {
  it('moves a month forward and back, across the end of a year', () => {
    expect(addMonths('2026-12', -1)).toBe('2026-11');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-11', 1)).toBe('2026-12');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-05', 0)).toBe('2026-05');
    expect(addMonths('2026-03', -15)).toBe('2024-12');
  });
});

describe('dayTotals', () => {
  it('counts each kind of day in a row of the attendance sheet and ignores days that have not come', () => {
    expect(
      dayTotals({
        name: 'Asha',
        role: 'Counsellor',
        d1: 'P',
        d2: 'L',
        d3: 'A',
        d4: 'O',
        d5: 'V',
        d6: 'P',
        d7: '',
        d8: null,
      }),
    ).toEqual({ P: 2, L: 1, V: 1, A: 1 });
  });
  it('is all zero for a row with no days', () => {
    expect(dayTotals({ name: 'Ravi' })).toEqual({ P: 0, L: 0, V: 0, A: 0 });
  });
});
