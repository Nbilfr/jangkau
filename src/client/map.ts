/** Peta: bidang waktu tempuh di WebGL2, jalur dan nama stasiun di Canvas 2D di atasnya. */
import { isBrt, SHAPE_UNIT, type Network } from '../engine/network.ts';
import type { Grid } from '../engine/reach.ts';
import type { State } from '../engine/scenario.ts';

export const INK = '#14181a', LOSS = '#d63a12', GAIN = '#1a56d6';

const VERTEX = `#version 300 es
uniform vec4 uView; uniform vec2 uSize; out vec2 vWorld;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vWorld = uView.xy + (p - .5) * uSize * uView.z * vec2(1, 1); gl_Position = vec4(p * 2. - 1., 0, 1); }`;

const FRAGMENT = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uBase, uNow; uniform vec4 uGrid; uniform vec2 uCells; uniform float uLimit, uPixel, uDiff; in vec2 vWorld; out vec4 color;
// Nilai di atas batas dijepit dulu. Tanpa itu, lompatan ke "tidak terjangkau" membuat turunan melonjak dan muncul bintik di tepi.
float at(sampler2D t, ivec2 c) { return any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, ivec2(uCells))) ? uLimit + 900. : min(texelFetch(t, c, 0).r, uLimit + 900.); }
float field(sampler2D t, vec2 g) { ivec2 c = ivec2(floor(g)); vec2 f = g - vec2(c); return mix(mix(at(t, c), at(t, c + ivec2(1, 0)), f.x), mix(at(t, c + ivec2(0, 1)), at(t, c + ivec2(1, 1)), f.x), f.y); }
vec3 band(float t) { return t < 900. ? vec3(1) : t < 1800. ? vec3(.945, .955, .957) : t < 2700. ? vec3(.875, .892, .896) : vec3(.80, .822, .828); }
float stripe(float d) { float w = 9. * uPixel, s = abs(fract(d / w) - .5) * w; return clamp(.5 + (1.9 * uPixel - s) / fwidth(d), 0., 1.); }
void main() {
  vec2 g = (vWorld - uGrid.xy) / uGrid.z - .5;
  float now = field(uNow, g), base = field(uBase, g), w = max(fwidth(now), 1.), wb = max(fwidth(base), 1.);
  float inNow = clamp(.5 + (uLimit - now) / w, 0., 1.), inBase = clamp(.5 + (uLimit - base) / wb, 0., 1.);
  vec3 ground = vec3(.565, .592, .608), c = mix(ground, band(now), inNow);
  float lost = uDiff * inBase * (1. - inNow), won = uDiff * inNow * (1. - inBase);
  c = mix(c, mix(vec3(.975, .90, .875), vec3(.84, .227, .07), stripe((vWorld.x + vWorld.y) * .7071)), lost);
  c = mix(c, mix(vec3(.875, .915, .99), vec3(.10, .337, .84), stripe((vWorld.x - vWorld.y) * .7071)), won);
  float edge = clamp(1.4 - abs(now - uLimit) / w, 0., 1.);
  c = mix(c, vec3(.078, .094, .102), edge * .85);
  if (uDiff < 0.) c = vec3(.80, .822, .828);
  color = vec4(c, 1);
}`;

interface Track { key: string; color: string; points: Float32Array; shift: number }
/** Jalur yang memakai rel yang sama dengan jalur lain digambar bersebelahan. */
const BESIDE = new Set(['lrtb:LRT_GREEN', 'ka:KAB_SHIA']);
/** Skala (piksel per meter) mulai dari mana halte BRT, lalu namanya, ditampilkan. */
const BRT_STOPS = 0.05, BRT_NAMES = 0.1;

export interface View { x: number; y: number; scale: number }
export interface Draft { points: [number, number][]; color: string; cursor: [number, number] | null }
export interface Scene {
  state: State; limit: number; origin: [number, number]; target: [number, number] | null; draft: Draft | null;
  added: { color: string; points: [number, number][] }[];
  city: { points: Float32Array; change: Float32Array } | null;
}

export class MapView {
  readonly view: View = { x: 0, y: 0, scale: 0.02 };
  scene: Scene | null = null;
  private readonly net: Network;
  private readonly grid: Grid;
  private readonly gl: WebGL2RenderingContext;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly box: HTMLElement;
  private readonly uniforms: Record<string, WebGLUniformLocation>;
  private readonly textures: WebGLTexture[];
  private readonly rail: Track[] = [];
  private readonly brt: Track[] = [];
  private readonly bus: { key: string; path: Path2D }[] = [];
  private readonly stations: { key: string; name: string; x: number; y: number; hub: boolean; brt: boolean }[] = [];
  private frame = 0;
  private hasDiff = false;
  private w = 1; private h = 1;
  private minScale = 0.004;
  private fitted = false;

  constructor(box: HTMLElement, under: HTMLCanvasElement, over: HTMLCanvasElement, net: Network, grid: Grid) {
    this.box = box; this.net = net; this.grid = grid;
    const gl = under.getContext('webgl2', { antialias: false, alpha: false }), ctx = over.getContext('2d');
    if (!gl || !ctx) throw new Error('Peramban ini tidak mendukung WebGL2, yang dipakai untuk menggambar peta.');
    this.gl = gl; this.ctx = ctx;
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Shader gagal');
      gl.attachShader(program, s);
    }
    gl.linkProgram(program); gl.useProgram(program); gl.bindVertexArray(gl.createVertexArray());
    this.uniforms = Object.fromEntries(['uView', 'uSize', 'uBase', 'uNow', 'uGrid', 'uCells', 'uLimit', 'uPixel', 'uDiff'].map((n) => [n, gl.getUniformLocation(program, n)!]));
    this.textures = [0, 1].map((unit) => {
      const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, grid.w, grid.h);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, grid.w, grid.h, gl.RED, gl.FLOAT, new Float32Array(grid.w * grid.h).fill(5400));
      return t;
    });
    gl.uniform1i(this.uniforms.uBase, 0); gl.uniform1i(this.uniforms.uNow, 1);
    gl.uniform4f(this.uniforms.uGrid, grid.x0, grid.y0, grid.cell, 0); gl.uniform2f(this.uniforms.uCells, grid.w, grid.h);
    under.addEventListener('webglcontextlost', (e) => e.preventDefault());
    under.addEventListener('webglcontextrestored', () => location.reload());
    this.prepare();
    new ResizeObserver(() => this.resize(under, over)).observe(box);
    this.resize(under, over);
  }

  private prepare() {
    const { net } = this;
    for (const s of net.shapes) {
      const line = net.lines[s.line];
      if (line.kind === 'rel' || line.kind === 'brt') {
        (line.kind === 'rel' ? this.rail : this.brt).push({ key: line.key, color: line.color, points: Float32Array.from(s.points, (v) => v * SHAPE_UNIT), shift: BESIDE.has(line.key) ? 1 : 0 });
      } else {
        const path = new Path2D(); for (let i = 0; i < s.points.length; i += 2) path.lineTo(s.points[i] * SHAPE_UNIT, s.points[i + 1] * SHAPE_UNIT);
        this.bus.push({ key: line.key, path });
      }
    }
    // Stasiun simpul: dilayani dua jalur kereta berbeda warna.
    const colors = net.stationName.map(() => new Set<string>());
    for (const p of net.patterns) { const l = net.lines[p.line]; if (l.kind === 'rel') for (const s of p.stops) if (net.station[s] >= 0) colors[net.station[s]].add(l.color); }
    net.stationName.forEach((name, id) => {
      let x = 0, y = 0, n = 0;
      net.station.forEach((s, i) => { if (s === id) { x += net.x[i]; y += net.y[i]; n++; } });
      this.stations.push({ key: net.stationKey[id], name, x: x / n, y: y / n, hub: colors[id].size > 1, brt: isBrt(net.stationKey[id]) });
    });
  }

  private resize(under: HTMLCanvasElement, over: HTMLCanvasElement) {
    const r = this.box.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height;
    for (const c of [under, over]) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
    this.gl.viewport(0, 0, under.width, under.height);
    this.minScale = Math.min(this.w / (this.grid.w * this.grid.cell), this.h / (this.grid.h * this.grid.cell)) * 0.9;
    if (!this.fitted) { this.fitted = true; this.view.scale = Math.min(this.w, this.h) / 24_000; }
    this.render();
  }

  setFields(base: Float32Array, now: Float32Array | null) {
    const { gl, grid } = this;
    [base, now ?? base].forEach((f, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, grid.w, grid.h, gl.RED, gl.FLOAT, f); });
    this.hasDiff = now !== null; this.render();
  }

  toWorld(px: number, py: number): [number, number] { return [this.view.x + (px - this.w / 2) / this.view.scale, this.view.y - (py - this.h / 2) / this.view.scale]; }
  toScreen(x: number, y: number): [number, number] { return [this.w / 2 + (x - this.view.x) * this.view.scale, this.h / 2 - (y - this.view.y) * this.view.scale]; }
  panBy(dx: number, dy: number) { this.view.x -= dx / this.view.scale; this.view.y += dy / this.view.scale; this.clamp(); this.render(); }
  zoomAt(px: number, py: number, factor: number) {
    const [x, y] = this.toWorld(px, py), scale = Math.max(this.minScale, Math.min(0.25, this.view.scale * factor));
    this.view.scale = scale; this.view.x = x - (px - this.w / 2) / scale; this.view.y = y + (py - this.h / 2) / scale; this.clamp(); this.render();
  }
  zoom(factor: number) { this.zoomAt(this.w / 2, this.h / 2, factor); }
  center(x: number, y: number) { this.view.x = x; this.view.y = y; this.clamp(); this.render(); }
  private clamp() { const g = this.grid; this.view.x = Math.max(g.x0, Math.min(g.x0 + g.w * g.cell, this.view.x)); this.view.y = Math.max(g.y0, Math.min(g.y0 + g.h * g.cell, this.view.y)); }

  stationNear(px: number, py: number, radius: number) {
    let best = null as (typeof this.stations)[number] | null, near = radius;
    for (const s of this.stations) { if (s.brt && this.view.scale < BRT_STOPS) continue; const [x, y] = this.toScreen(s.x, s.y), d = Math.hypot(x - px, y - py); if (d < near) { near = d; best = s; } }
    return best;
  }

  render() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); }); }

  private stroke(points: ArrayLike<number>, shift: number) {
    const { ctx } = this; ctx.beginPath();
    let px = 0, py = 0;
    for (let i = 0; i < points.length; i += 2) {
      let [x, y] = this.toScreen(points[i], points[i + 1]);
      if (shift) {
        const a = Math.max(0, i - 2), b = Math.min(points.length - 2, i + 2), dx = points[b] - points[a], dy = -(points[b + 1] - points[a + 1]), l = Math.hypot(dx, dy) || 1;
        x -= (dy / l) * shift; y += (dx / l) * shift;
      }
      if (i && Math.abs(x - px) + Math.abs(y - py) < 0.7 && i < points.length - 2) continue;
      ctx.lineTo(x, y); px = x; py = y;
    }
    ctx.stroke();
  }

  private draw() {
    const { gl, ctx, view, scene, w, h, uniforms: u } = this;
    if (!scene) return;
    const dpr = ctx.canvas.width / w;
    gl.uniform4f(u.uView, view.x, view.y, 1 / view.scale, 0); gl.uniform2f(u.uSize, w, h); gl.uniform1f(u.uPixel, 1 / view.scale);
    gl.uniform1f(u.uLimit, scene.limit); gl.uniform1f(u.uDiff, scene.city ? -1 : this.hasDiff ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h); ctx.lineJoin = ctx.lineCap = 'round';
    const { closedLines, closedStations } = scene.state;
    ctx.save();
    ctx.setTransform(dpr * view.scale, 0, 0, -dpr * view.scale, dpr * (w / 2 - view.x * view.scale), dpr * (h / 2 + view.y * view.scale));
    ctx.strokeStyle = 'rgba(20,24,26,.2)'; ctx.lineWidth = Math.min(1.6, Math.max(0.6, view.scale * 40)) / view.scale;
    for (const b of this.bus) if (!closedLines.has(b.key)) ctx.stroke(b.path);
    ctx.restore();

    if (scene.city) this.drawCity(scene.city);

    const thick = Math.min(8, Math.max(2.6, 2 + view.scale * 75)), thin = Math.max(1.6, thick * 0.55);
    for (const r of this.brt) {
      const shut = closedLines.has(r.key); ctx.strokeStyle = shut ? INK : r.color; ctx.lineWidth = shut ? 1.2 : thin; ctx.globalAlpha = shut ? 0.55 : 1;
      if (shut) ctx.setLineDash([2, 5]); this.stroke(r.points, 0); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    for (const r of this.rail) if (closedLines.has(r.key)) { ctx.strokeStyle = INK; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.4; ctx.setLineDash([2, 5]); this.stroke(r.points, r.shift * thick); ctx.setLineDash([]); ctx.globalAlpha = 1; }
    for (const pass of [0, 1]) for (const r of this.rail) if (!closedLines.has(r.key)) { ctx.strokeStyle = pass ? r.color : '#fff'; ctx.lineWidth = pass ? thick : thick + 2.4; this.stroke(r.points, r.shift * thick); }
    for (const l of [...scene.added, ...(scene.draft ? [{ color: scene.draft.color, points: scene.draft.cursor ? [...scene.draft.points, scene.draft.cursor] : scene.draft.points }] : [])]) {
      const flat = l.points.flat();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = thick + 2.4; this.stroke(flat, 0); ctx.strokeStyle = l.color; ctx.lineWidth = thick; this.stroke(flat, 0);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = INK; ctx.lineWidth = 1.5;
      for (const p of l.points) { const [x, y] = this.toScreen(...p); ctx.beginPath(); ctx.arc(x, y, thick * 0.6, 0, 7); ctx.fill(); ctx.stroke(); }
    }
    this.drawStations(closedStations, thick, scene);
    if (scene.target) { const [x, y] = this.toScreen(...scene.target); ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x, y, 8, 0, 7); ctx.stroke(); ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.stroke(); }
    if (scene.city) return;
    const [ox, oy] = this.toScreen(...scene.origin);
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ox, oy, 14, 0, 7); ctx.fill(); ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(ox, oy, 11.5, 0, 7); ctx.fill(); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ox, oy, 4, 0, 7); ctx.fill();
  }

  private drawStations(closed: ReadonlySet<string>, thick: number, scene: Scene) {
    const { ctx, view, w, h } = this, taken: [number, number, number, number][] = [];
    const [ox, oy] = this.toScreen(...scene.origin); taken.push([ox - 16, oy - 16, ox + 16, oy + 16]);
    const shown = this.stations.filter((s) => !s.brt || view.scale >= BRT_STOPS || closed.has(s.key)).map((s) => ({ s, p: this.toScreen(s.x, s.y) })).filter(({ p }) => p[0] > -80 && p[0] < w + 80 && p[1] > -20 && p[1] < h + 20).sort((a, b) => +b.s.hub - +a.s.hub || +a.s.brt - +b.s.brt);
    const r = Math.max(1.6, thick * 0.42);
    if (view.scale > 0.012) for (const { s, p } of shown) {
      if (closed.has(s.key)) { const d = 5; for (const c of ['#fff', LOSS]) { ctx.strokeStyle = c; ctx.lineWidth = c === LOSS ? 3 : 6; ctx.beginPath(); ctx.moveTo(p[0] - d, p[1] - d); ctx.lineTo(p[0] + d, p[1] + d); ctx.moveTo(p[0] + d, p[1] - d); ctx.lineTo(p[0] - d, p[1] + d); ctx.stroke(); } continue; }
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p[0], p[1], s.hub ? r * 1.7 : s.brt ? r * 0.75 : r, 0, 7); ctx.fill();
      if (s.hub) { ctx.strokeStyle = INK; ctx.lineWidth = 1.6; ctx.stroke(); }
    }
    ctx.textBaseline = 'middle';
    for (const { s, p } of shown) {
      if (s.brt ? view.scale < BRT_NAMES : !s.hub && view.scale < 0.032) continue;
      const size = s.hub ? 13 : s.brt ? 11.5 : 12; ctx.font = `${s.hub ? 700 : s.brt ? 400 : 500} ${size}px "Overpass Variable", sans-serif`;
      const tw = ctx.measureText(s.name).width, gap = r * 1.7 + 5;
      for (const [dx, dy] of [[gap, 0], [-gap - tw, 0], [-tw / 2, -gap - 6], [-tw / 2, gap + 7]]) {
        const x = p[0] + dx, y = p[1] + dy, b: [number, number, number, number] = [x - 3, y - 8, x + tw + 3, y + 8];
        if (b[0] < 4 || b[2] > w - 4 || taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue;
        taken.push(b); ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.strokeText(s.name, x, y + 1); ctx.fillStyle = INK; ctx.fillText(s.name, x, y + 1);
        break;
      }
    }
  }

  /** Kotak satu kilometer: makin besar isinya, makin besar bagian jangkauan yang berubah. */
  private drawCity({ points, change }: { points: Float32Array; change: Float32Array }) {
    const { ctx, view } = this, full = 1000 * view.scale;
    for (let i = 0; i < change.length; i++) {
      const c = change[i]; if (Math.abs(c) < 0.03) continue;
      const [x, y] = this.toScreen(points[i * 2], points[i * 2 + 1]), side = full * Math.sqrt(Math.min(1, Math.abs(c) / 0.6)) * 0.96;
      ctx.fillStyle = c < 0 ? LOSS : GAIN; ctx.globalAlpha = 0.86;
      if (c < 0) ctx.fillRect(x - side / 2, y - side / 2, side, side); else { ctx.beginPath(); ctx.arc(x, y, side / 2, 0, 7); ctx.fill(); }
    }
    ctx.globalAlpha = 1;
  }
}
