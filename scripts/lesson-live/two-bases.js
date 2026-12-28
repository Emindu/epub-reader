// One arrow and a second basis that turns: the arrow stays, its coordinates change.
root.innerHTML = `<svg viewBox="0 0 520 330" role="img" style="cursor:pointer"></svg>
<label style="display:block;text-align:left;font-size:14px">Turn the basis <input type="range" min="0" max="90" step="1" value="45"></label>
<p id="says" style="margin:.3em 0;font-size:15px"></p><p style="margin:.2em 0;font-size:13px;opacity:.75">Drag the tip of v to move it.</p>`;
const slider = root.querySelector('input'), svg = root.querySelector('svg');
const U = 62, O = [200, 262];
let v = [3, 2];
const P = p => [O[0] + p[0] * U, O[1] - p[1] * U];
const line = (a, b, attrs) => { const [p, q] = [P(a), P(b)]; return `<line x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}" ${attrs}/>`; };
const arrow = (to, color, width, name) => {
  const [x, y] = P(to), a = Math.atan2(O[1] - y, x - O[0]), h = width * 4;
  const wing = d => `${x - h * Math.cos(a + d)},${y + h * Math.sin(a + d)}`;
  return line([0, 0], to, `stroke="${color}" stroke-width="${width}"`) + `<polygon points="${x},${y} ${wing(.45)} ${wing(-.45)}" fill="${color}"/>` +
    `<text x="${x + 9}" y="${y - 7}" font-size="17" fill="${color}">${name}</text>`;
};
function draw() {
  const t = slider.value * Math.PI / 180, s = 1 + .4142 * Math.sin(2 * t);
  const b1 = [s * Math.cos(t), s * Math.sin(t)], b2 = [-s * Math.sin(t), s * Math.cos(t)];
  const c1 = (v[0] * b1[0] + v[1] * b1[1]) / (s * s), c2 = (v[0] * b2[0] + v[1] * b2[1]) / (s * s);
  const corner = [c1 * b1[0], c1 * b1[1]], dash = 'stroke="var(--accent)" stroke-width="2" stroke-dasharray="6 5"';
  svg.innerHTML = line([-3, 0], [5, 0], 'stroke="var(--ink)" stroke-opacity=".25"') + line([0, -1], [0, 4.2], 'stroke="var(--ink)" stroke-opacity=".25"') +
    line([0, 0], corner, dash) + line(corner, v, dash) + arrow(b1, 'var(--accent)', 2.5, 'b₁') + arrow(b2, 'var(--accent)', 2.5, 'b₂') + arrow(v, 'var(--ink)', 3.5, 'v');
  const n = x => (Math.round(x * 100) / 100 || 0).toString();
  root.querySelector('#says').innerHTML = `Standard basis: (${n(v[0])}, ${n(v[1])}). This basis: <b style="color:var(--accent)">(${n(c1)}, ${n(c2)})</b>.`;
}
const move = e => {
  if (!e.buttons) return;
  const box = svg.getBoundingClientRect(), k = 520 / box.width;
  const x = ((e.clientX - box.left) * k - O[0]) / U, y = (O[1] - (e.clientY - box.top) * k) / U;
  v = [Math.round(Math.max(-2.5, Math.min(4.5, x)) * 10) / 10, Math.round(Math.max(-.6, Math.min(3.8, y)) * 10) / 10];
  draw();
};
svg.addEventListener('pointerdown', e => { svg.setPointerCapture(e.pointerId); move(e); });
svg.addEventListener('pointermove', move);
slider.oninput = draw;
draw();
