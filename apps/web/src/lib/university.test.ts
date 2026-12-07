import { describe, expect, it } from 'vitest';
import { manualName, sameCollege } from './university';

const list = [
  { name: 'Parul University', location: { id: 'vad' } },
  { name: 'Parul University', location: { id: 'ahm' } },
  { name: 'Parul Institute', location: null },
];

describe('a university typed by hand', () => {
  it('tidies the spaces and ignores a name too short to be one', () => {
    expect(manualName('  Parul   University ')).toBe('Parul University');
    expect(manualName(' P ')).toBeNull();
    expect(manualName(null)).toBeNull();
  });

  it('is the one already listed when only capitals or spaces differ', () => {
    expect(sameCollege(list, ' parul  UNIVERSITY ')).toBe(list[0]);
  });

  it('prefers the one in the city searched in', () => {
    expect(sameCollege(list, 'Parul University', 'ahm')).toBe(list[1]);
  });

  it('is not a university with a merely similar name', () => {
    expect(sameCollege(list, 'Parul')).toBeUndefined();
  });
});
