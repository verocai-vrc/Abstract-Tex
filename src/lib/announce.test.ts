import { describe, expect, it } from 'vitest';
import { compileAnnouncement } from './announce';

describe('compileAnnouncement', () => {
  it('says each stage once, in words', () => {
    expect(compileAnnouncement('idle', 0, 0)).toBe('');
    expect(compileAnnouncement('running', 0, 0)).toBe('Making the PDF');
    expect(compileAnnouncement('ok', 700, 0)).toBe('PDF ready in 0.7 seconds');
    expect(compileAnnouncement('error', 0, 1)).toBe('PDF not made: 1 error');
    expect(compileAnnouncement('error', 0, 3)).toBe('PDF not made: 3 errors');
    expect(compileAnnouncement('failed', 0, 0)).toBe('PDF not made');
  });
});
