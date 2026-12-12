// The part of the screen the island really shows through (#250): on a phone, between the buttons at the top and the
// panel at the bottom; on a wide screen, left of the side panel. The camera centres on the middle of it, the pointer
// to an off-screen being keeps inside it, and a being's tag hides rather than slide under the buttons.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Layout {
  width: number;
  height: number;
  /** Phones and narrow windows: buttons across the top, the panel as a sheet along the bottom. */
  narrow: boolean;
  panelOpen: boolean;
  /** Where the panel's box starts, as laid out (ignoring the slide it opens and closes with). */
  panelLeft: number;
  panelTop: number;
  /** The bottom edge of the buttons at the top left, and of anything showing just under them (the replay offer). */
  navBottom: number;
}

/** The visible part of the screen, in CSS pixels. */
export function visibleBox(l: Layout): Box {
  if (l.narrow) {
    return {
      left: 0,
      top: Math.min(l.navBottom + 8, l.height / 2),
      right: l.width,
      bottom: l.panelOpen ? Math.max(l.panelTop - 8, l.height / 2) : l.height,
    };
  }
  // On a wide screen the buttons sit in a corner, so they don't take a band off the top.
  return { left: 0, top: 0, right: l.panelOpen ? Math.max(l.panelLeft - 16, l.width / 2) : l.width, bottom: l.height };
}

/**
 * How far to slide the camera's picture (for THREE.PerspectiveCamera.setViewOffset) so that what it looks at lands in
 * the middle of the box rather than the middle of the screen. `above` is how much room, in pixels, the thing looked at
 * needs over it (the being's tag): it is set lower in the box when the middle would leave too little, but never lower
 * than the box's bottom quarter.
 */
export function viewShift(width: number, height: number, box: Box, above = 0): [x: number, y: number] {
  const mid = (box.top + box.bottom) / 2;
  const y = Math.min(Math.max(mid, box.top + above), box.bottom - (box.bottom - box.top) / 4);
  return [width / 2 - (box.left + box.right) / 2, height / 2 - Math.max(mid, y)];
}

/** Whether a tag hanging up from a point at screen height y (its bottom edge) would reach under the top buttons. */
export function tagUnderNav(y: number, tagHeight: number, box: Box, narrow: boolean): boolean {
  return narrow && y - tagHeight < box.top;
}
