// Gradient descent on 2 theta squared, with the step size on a slider.
root.innerHTML = `<label style="display:block;text-align:left;font-size:14px">Step size <b id="eta"></b>
<input type="range" min="0.02" max="0.56" step="0.01" value="0.4"></label><svg viewBox="0 0 520 260" role="img"></svg><p id="says" style="margin:.3em 0;font-size:15px"></p>`;
const slider = root.querySelector('input'), svg = root.querySelector('svg');
const X = v => 260 + v * 95, Y = v => 235 - v * v * 45;
function draw() {
  const eta = Number(slider.value), r = 1 - 4 * eta, at = [1];
  for (let i = 0; i < 12; i++) at.push(at[i] * r);
  let curve = '';
  for (let v = -2.2; v <= 2.2; v += .05) curve += `${curve ? 'L' : 'M'}${X(v).toFixed(1)} ${Y(v).toFixed(1)}`;
  const seen = at.filter(v => Math.abs(v) <= 2.2);
  svg.innerHTML = `<path d="${curve}" fill="none" stroke="var(--ink)" stroke-opacity=".45" stroke-width="2"/>
<path d="${seen.map((v, i) => `${i ? 'L' : 'M'}${X(v).toFixed(1)} ${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-dasharray="4 4"/>` +
    seen.map((v, i) => `<circle cx="${X(v).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${i ? 4 : 7}" fill="var(--accent)"/>`).join('') +
    `<text x="${X(1) + 14}" y="${Y(1) + 5}" fill="var(--ink)" font-size="15">start, theta = 1</text>`;
  root.querySelector('#eta').textContent = eta.toFixed(2);
  root.querySelector('#says').textContent = `Each step multiplies theta by ${r.toFixed(2)}. ` + (Math.abs(r) < .005 ? 'It lands on the minimum in one step.'
    : Math.abs(r + 1) < .005 ? 'It bounces between +1 and -1 for ever.' : r < -1 ? 'It overshoots by more each time: the loss blows up.'
    : r < 0 ? 'It overshoots, but still settles.' : 'It settles from one side.');
}
slider.oninput = draw;
draw();
