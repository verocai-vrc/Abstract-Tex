import { describe, expect, it } from 'vitest';
import {
  clampPercent,
  nextStep,
  pageFromInput,
  percentOf,
  scaleFor,
  scrollKey,
  wheelPercent,
  ZOOM_LIST,
  ZOOM_STEPS,
  zoomKey,
} from './zoom';

describe('zoom', () => {
  it('steps through the list, from between two steps to the next one', () => {
    expect(nextStep(100, 1)).toBe(110);
    expect(nextStep(100, -1)).toBe(90);
    expect(nextStep(87, 1)).toBe(90); // Fit width in a narrow pane
    expect(nextStep(87, -1)).toBe(75);
    expect(nextStep(400, 1)).toBe(400);
    expect(nextStep(25, -1)).toBe(25);
    expect(nextStep(26, -1)).toBe(25);
  });
  it('keeps every zoom between 25% and 400%', () => {
    expect(clampPercent(10)).toBe(25);
    expect(clampPercent(900)).toBe(400);
    expect(wheelPercent(100, -120)).toBe(110);
    expect(wheelPercent(100, 120)).toBe(90);
    expect(wheelPercent(390, -120)).toBe(400);
  });
  it('does not move for a wheel that did not turn, and a pinch moves by what it sent', () => {
    expect(wheelPercent(100, 0)).toBe(100);
    // A trackpad pinch sends many small events: each is a fraction of a notch, never a whole one.
    expect(wheelPercent(100, -5)).toBe(101);
    expect(wheelPercent(100, 5)).toBe(99);
    expect(wheelPercent(100, -1)).toBe(101); // it still moves, so a slow pinch is not stuck
    expect(wheelPercent(100, 1)).toBe(99);
    expect(wheelPercent(100, -240)).toBe(110); // a fast wheel is one notch, not two
  });
  it('reads the percentage of a pdf.js scale', () => {
    expect(percentOf(0.8712)).toBe(87);
    expect(percentOf(1)).toBe(100);
  });
  it('turns a choice into a pdf.js scale', () => {
    const presets = { pageWidth: 1.2, pageFit: 0.8 };
    expect(scaleFor({ kind: 'percent', percent: 150 }, presets)).toBe(1.5);
    expect(scaleFor({ kind: 'fit-width' }, presets)).toBeCloseTo(1.2 * 0.94);
    expect(scaleFor({ kind: 'whole-page' }, presets)).toBeCloseTo(0.8 * 0.94);
  });
  it('knows the zoom keys on any layout, the number pad and macOS', () => {
    const ctrl = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
    expect(zoomKey({ key: '=', ...ctrl })).toBe('in');
    expect(zoomKey({ key: '+', ...ctrl, shiftKey: true })).toBe('in');
    expect(zoomKey({ key: '-', ...ctrl })).toBe('out');
    expect(zoomKey({ key: '0', ...ctrl })).toBe('fit-width');
    expect(zoomKey({ key: '=', ...ctrl, ctrlKey: false, metaKey: true })).toBe('in');
    expect(zoomKey({ key: '=', ...ctrl, altKey: true })).toBeNull();
    expect(zoomKey({ key: '=', ...ctrl, ctrlKey: false })).toBeNull();
  });
  it('knows the keys that move through the PDF, and only without Ctrl or Alt', () => {
    const plain = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(scrollKey({ key: 'PageDown', ...plain })).toBe('screen-down');
    expect(scrollKey({ key: 'PageUp', ...plain })).toBe('screen-up');
    expect(scrollKey({ key: 'Home', ...plain })).toBe('start');
    expect(scrollKey({ key: 'End', ...plain })).toBe('end');
    expect(scrollKey({ key: 'End', ...plain, ctrlKey: true })).toBeNull();
    expect(scrollKey({ key: 'a', ...plain })).toBeNull();
  });
  it('takes a typed page only if the document has it', () => {
    expect(pageFromInput('7', 12)).toBe(7);
    expect(pageFromInput(' 7 ', 12)).toBe(7);
    for (const typed of ['0', '13', 'abc', '3.5', '', '-2']) expect(pageFromInput(typed, 12)).toBeNull();
  });
  it('offers the list the design names', () => {
    expect(ZOOM_STEPS).toEqual([25, 50, 75, 90, 100, 110, 125, 150, 175, 200, 300, 400]);
    expect(ZOOM_LIST).toEqual([50, 75, 100, 125, 150, 200]);
  });
});
