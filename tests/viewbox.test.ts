import { describe, expect, it } from 'vitest';
import { tagUnderNav, viewShift, visibleBox, type Layout } from '../client/src/ui/viewbox';

// #250: on a phone the island shows only between the buttons at the top and the panel at the bottom.
const phone: Layout = { width: 390, height: 844, narrow: true, panelOpen: true, panelLeft: 8, panelTop: 448, navBottom: 84 };
const desk: Layout = { width: 1280, height: 800, narrow: false, panelOpen: true, panelLeft: 908, panelTop: 12, navBottom: 52 };

describe('the visible part of the screen', () => {
  it('on a phone, runs from under the buttons to the top of the panel', () => {
    expect(visibleBox(phone)).toEqual({ left: 0, top: 92, right: 390, bottom: 440 });
    // The panel hidden, it runs to the bottom of the screen.
    expect(visibleBox({ ...phone, panelOpen: false }).bottom).toBe(844);
  });

  it('on a wide screen, is everything left of the side panel (the buttons only take a corner)', () => {
    expect(visibleBox(desk)).toEqual({ left: 0, top: 0, right: 892, bottom: 800 });
    expect(visibleBox({ ...desk, panelOpen: false }).right).toBe(1280);
  });

  it('never shrinks below half the screen, whatever the layout reports', () => {
    const b = visibleBox({ ...phone, navBottom: 600, panelTop: 100 });
    expect(b.top).toBeLessThanOrEqual(422);
    expect(b.bottom).toBeGreaterThanOrEqual(422);
  });
});

describe('centring the camera on it', () => {
  it('slides the picture so the middle of the visible part is where the camera looks', () => {
    const box = visibleBox(phone);
    const [x, y] = viewShift(390, 844, box);
    expect(x).toBe(0);
    expect(844 / 2 - y).toBe((92 + 440) / 2); // the look-at point lands mid-strip, not under the panel
    const [dx] = viewShift(1280, 800, visibleBox(desk));
    expect(1280 / 2 - dx).toBe(892 / 2);
  });

  it('sets the being lower when its tag needs the room above it, but not into the bottom quarter', () => {
    const box = visibleBox(phone); // 92 to 440
    const at = (above: number) => 844 / 2 - viewShift(390, 844, box, above)[1];
    expect(at(0)).toBe(266);
    expect(at(100)).toBe(266); // the middle already leaves 174 above
    expect(at(220)).toBe(312); // 92 + 220
    expect(at(900)).toBe(440 - 348 / 4); // held out of the bottom quarter
  });

  it('hides a tag that would reach under the buttons, on a phone only', () => {
    const box = visibleBox(phone);
    expect(tagUnderNav(150, 81, box, true)).toBe(true);
    expect(tagUnderNav(200, 81, box, true)).toBe(false);
    expect(tagUnderNav(150, 81, box, false)).toBe(false);
  });
});
