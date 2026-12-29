// 책 쪽 그림 위에 주황색 형광 세모를 놓고 지운다. 세모 하나는 [왼쪽, 위, 너비, 높이]이고 그림의 너비를 1000으로 본 좌표다.
const Marker = (() => {
  const TAP = 12, SIZE = [90, 64], BASE = 20, PAD = 10;   // 이보다 적게 움직이면 톡 누른 것. 톡 눌렀을 때의 크기. 단어 가운데에서 밑변까지(아랫줄 글자를 지나지 않게). 지울 때 봐주는 둘레
  let tool = '', cur = null, find = () => null, changed = () => {};
  const span = v => [Math.min(...v), Math.max(...v)];
  // 누른 자리는 정한 크기로, 긋거나 세모를 그린 자리는 지나간 자리를 덮는 크기로 만든다.
  function box(pts) {
    const [x0, x1] = span(pts.map(p => p[0])), [y0, y1] = span(pts.map(p => p[1])), tap = Math.max(x1 - x0, y1 - y0) < TAP;
    const w = tap ? SIZE[0] : Math.max(x1 - x0, 50), low = Math.min(SIZE[1], w * .75), flat = y1 - y0 < low;   // flat: 톡 누르거나 옆으로 그은 것
    return [(x0 + x1 - w) / 2, flat ? (y0 + y1) / 2 + BASE - low : y0, w, flat ? low : y1 - y0].map(Math.round);
  }
  const shape = ([x, y, w, h]) => `<polygon points="${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}"/>`;
  const inside = ([x, y, w, h], px, py) => py > y - PAD && py < y + h + PAD && Math.abs(px - x - w / 2) < w / 2 * Math.max(0, Math.min(1, (py - y) / h)) + PAD;
  function draw() {
    const el = document.querySelector('.marks'), list = find(); if (!el || !list) return;
    el.innerHTML = [...list, ...(cur?.tool === 'mark' ? [box(cur.pts)] : [])].map(shape).join('');
  }
  function wipe([x, y]) {   // 겹친 곳에서는 나중에 놓은 것 하나만
    const list = find(), i = list.findLastIndex ? list.findLastIndex(t => inside(t, x, y)) : list.map(t => inside(t, x, y)).lastIndexOf(true);
    if (i >= 0) { list.splice(i, 1); cur.hit = true; }
  }
  const at = e => { const r = cur.el.getBoundingClientRect(); return [(e.clientX - r.left) * 1000 / r.width, (e.clientY - r.top) * 1000 / r.width]; };
  function start(e) {
    const el = e.target.closest?.('.marks');
    if (!el || !tool || cur || e.button > 0 || !Ink.takes(e)) return;
    cur = { el, tool, id: e.pointerId, finger: e.pointerType === 'touch', pts: [], hit: false };
    cur.pts.push(at(e));
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* 없어도 된다 */ }
    if (tool === 'erase' && !cur.finger) wipe(cur.pts[0]);
    draw();
  }
  function move(e) {
    if (!cur || e.pointerId !== cur.id) return;
    const p = at(e), last = cur.pts[cur.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 4) return;
    cur.pts.push(p);
    if (cur.tool === 'erase' && !cur.finger) wipe(p);
    draw();
  }
  // 손가락으로 화면을 미는 것이면 pointercancel이 와서 아무것도 하지 않는다.
  function end(e) {
    if (!cur || e.pointerId !== cur.id) return;
    const list = find(), done = e.type === 'pointerup';
    if (done && cur.tool === 'erase' && cur.finger) cur.pts.forEach(wipe);
    if (done && cur.tool === 'mark' && list) {
      const b = box(cur.pts), same = t => Math.hypot(t[0] + t[2] / 2 - b[0] - b[2] / 2, t[1] + t[3] / 2 - b[1] - b[3] / 2) < 20;
      if (!list.some(same)) { list.push(b); cur.hit = true; }   // 같은 자리를 또 누르면 겹쳐 놓지 않는다
    }
    const hit = cur.hit; cur = null; draw();
    if (hit) changed();
  }
  const bar = () => '<div class="tools" role="toolbar" aria-label="표시 도구"><button data-marker="mark"><i class="tri">▲</i> 세모</button><button data-marker="erase">지우개</button></div>';
  function show() {
    cur = null; draw();
    for (const b of document.querySelectorAll('[data-marker]')) b.setAttribute('aria-pressed', b.dataset.marker === tool);
    document.querySelector('.marks')?.classList.toggle('on', !!tool);
  }
  document.addEventListener('pointerdown', start);
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  // 펜으로 표시할 때는 화면이 밀리지 않게 하고, 손가락은 위아래로 밀 수 있게 둔다.
  document.addEventListener('touchstart', e => { if (cur && !cur.finger && e.target.closest?.('.marks')) e.preventDefault(); }, { passive: false });
  document.addEventListener('click', e => { const b = e.target.closest('[data-marker]'); if (b) { tool = tool === b.dataset.marker ? '' : b.dataset.marker; show(); } });
  return { bar, show, off: () => { tool = ''; }, setup: (f, c) => { find = f; changed = c; } };
})();
