// On-screen joystick for walking on touch screens: the same movement as WASD.
// Push it a little to walk, all the way to run. Dragging elsewhere still turns the view; pinching zooms.

export function touchJoystick(el: HTMLElement, onMove: (fwd: number, side: number, run: boolean) => void) {
  const knob = el.querySelector<HTMLElement>('.knob')!;
  let id: number | null = null;
  let cx = 0;
  let cy = 0;
  const radius = () => el.clientWidth / 2;

  const update = (x: number, y: number) => {
    const r = radius();
    let dx = x - cx;
    let dy = y - cy;
    const d = Math.hypot(dx, dy);
    if (d > r) {
      dx = (dx / d) * r;
      dy = (dy / d) * r;
    }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const k = Math.min(1, d / r);
    // A small dead zone so resting a thumb on it doesn't drift.
    const live = k < 0.15 ? 0 : 1;
    onMove((-dy / r) * live, (dx / r) * live, k > 0.92);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    id = null;
    knob.style.transform = '';
    el.classList.remove('active');
    onMove(0, 0, false);
  };

  el.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    el.setPointerCapture(e.pointerId);
    const box = el.getBoundingClientRect();
    cx = box.left + box.width / 2;
    cy = box.top + box.height / 2;
    el.classList.add('active');
    update(e.clientX, e.clientY);
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId === id) update(e.clientX, e.clientY);
  });
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}
