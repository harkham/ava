// The hive of the website: a field of honeycomb cells in relief, as in the interface (web/src/Honeycomb.tsx), but alive.
// Each agent has its cell. It rises and lights up when it works, and the light falls on the cells around it. WebGL 2
// without a library: one prism drawn many times, the height of every cell in a texture (it gives the shadows of the sun),
// and small lights for the tasks that fly from one cell to another.
//
// createHive() returns null when WebGL 2 is missing: the page must read well without it.

import { frames } from './frames.js';

export const VIOLET = [0.718, 0.643, 1];
export const BLUE = [0.42, 0.76, 1];
export const GREEN = [0.68, 0.9, 0.52];
export const RED = [1, 0.36, 0.44];

// The icons of the interface (web/src/lib.tsx), engraved on the cells. “ava” is the logo, filled.
const ICONS = {
  ava: '',
  news: 'M20.5 10a8.8 8.8 0 1 1-6.5-6.5 M16.5 11a4.6 4.6 0 1 1-3.5-3.5 M12 12l8-8',
  spending: 'M10 3.5a8.6 8.6 0 1 0 10.5 10H10z M14 2.5a8 8 0 0 1 7.5 7.5H14z',
  mail: 'M3 6q0-1 1-1h16q1 0 1 1v12q0 1-1 1H4q-1 0-1-1Z M3 6l9 7 9-7',
  calendar: 'M4 5.5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2',
  phone: 'M8.5 2.8h7A1.7 1.7 0 0 1 17.2 4.5v15a1.7 1.7 0 0 1-1.7 1.7h-7a1.7 1.7 0 0 1-1.7-1.7v-15a1.7 1.7 0 0 1 1.7-1.7z M10.8 18.2h2.4',
  servers: 'M4 4.5h16v6H4z M4 13.5h16v6H4z M7.5 7.5h.2 M7.5 16.5h.2 M11 7.5h5 M11 16.5h5',
  notebook: 'M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2z M5 19a2 2 0 0 1 2-2h12 M9 3v7l2-1.6 2 1.6V3',
  documents: 'M6 3h8l5 5v13H5V3z M14 3v5h5 M9 12h6 M9 16h4',
  backup: 'M7 10.5V8a5 5 0 0 1 10 0v2.5 M5.5 10.5h13v10h-13z M12 14.5v2.5',
  daily: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4 6 18 M18 6l1.4-1.4',
  quiet: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z',
  web: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M3.5 12h17 M12 3.5c2.4 2.3 3.5 5.2 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.2-3.5-8.5s1.1-6.2 3.5-8.5z',
  bell: 'M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z M10 21h4',
  coach: 'M2 12h5l3-8 4 16 3-8h5',
  sms: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10l-6 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z M7 9h10 M7 13h6',
};
const NAMES = Object.keys(ICONS);
const LIGHTS = 10;
const SPRITES = 160;
const ROOT3 = Math.sqrt(3);
/** The width of the joint between two cells. */
const SIZE = 0.955;
/** How deep a cell goes below the ground. */
const FOOT = -2.6;

const CELLS_VERTEX = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aAlong;
layout(location=3) in vec4 aCell;
layout(location=4) in vec4 aGlow;
uniform mat4 uCamera;
// Never read outside the shape: at its edges, the values would go too far and draw a dotted line.
centroid out vec3 vWorld; centroid out vec3 vLocal; out vec3 vNormal; centroid out float vAlong;
flat out vec4 vCell; flat out vec4 vGlow;
void main() {
  float y = mix(${FOOT.toFixed(1)}, aCell.z, aPos.y);
  vWorld = vec3(aCell.x + aPos.x, y, aCell.y + aPos.z);
  vLocal = vec3(aPos.x, y, aPos.z);
  vNormal = aNormal; vAlong = aAlong; vCell = aCell; vGlow = aGlow;
  gl_Position = uCamera * vec4(vWorld, 1.0);
}`;

const CELLS_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
centroid in vec3 vWorld; centroid in vec3 vLocal; in vec3 vNormal; centroid in float vAlong;
flat in vec4 vCell; flat in vec4 vGlow;
uniform sampler2D uHeights; uniform sampler2D uIcons;
uniform vec2 uGrid;           // rows, columns
uniform vec3 uFace, uSide, uLine; // the cells: top, sides, edges
uniform vec3 uAmbient, uSun, uSunDir;
uniform float uShadow;        // 0: no shadow to compute
uniform vec3 uFog; uniform vec4 uFade; // the center of what is seen (x, z), where it starts to fade, where it is gone
uniform vec3 uLightPos[${LIGHTS}]; uniform vec3 uLightColor[${LIGHTS}]; uniform int uLights;
uniform vec3 uInk;
uniform float uLayer;         // how thick one version of an agent is (improve.js), or 0
uniform vec3 uSettled;        // the color of the versions under the last one
out vec4 color;

float heightAt(vec2 w) {
  // From a place on the ground to its cell: axial coordinates, rounded to the nearest cell.
  float r = w.y / 1.5, q = w.x / ${ROOT3.toFixed(6)} - r * 0.5, s = -q - r;
  vec3 c = round(vec3(q, r, s)), d = abs(c - vec3(q, r, s));
  if (d.x > d.y && d.x > d.z) c.x = -c.y - c.z; else if (d.y > d.z) c.y = -c.x - c.z;
  int row = int(c.y), col = int(c.x) + (row - (row & 1)) / 2;
  if (row < 0 || col < 0 || row >= int(uGrid.x) || col >= int(uGrid.y)) return -9.0;
  return texelFetch(uHeights, ivec2(col, row), 0).r;
}

float sunlight(vec3 from) {
  if (uShadow < 0.01) return 1.0;
  float lit = 1.0;
  for (int i = 1; i <= 22; i++) {
    float t = float(i) * 0.24;
    vec3 p = from + uSunDir * t;
    if (p.y > 3.4) break;
    lit = min(lit, 0.5 + 5.0 * (p.y - heightAt(p.xz)) / t);
    if (lit < 0.0) break;
  }
  return mix(1.0, smoothstep(0.0, 1.0, clamp(lit, 0.0, 1.0)), uShadow);
}

void main() {
  bool top = vNormal.y > 0.5;
  vec3 n = normalize(vNormal);
  float below = vCell.z - vWorld.y;

  // How far each edge of the cell is, and the shade of the higher cells next to it.
  float edge = 9.0, shade = 1.0;
  if (top) {
    for (int i = 0; i < 6; i++) {
      float a = float(i) * 1.0471976;
      vec2 out2 = vec2(cos(a), sin(a));
      float d = ${((ROOT3 / 2) * SIZE).toFixed(5)} - dot(vLocal.xz, out2);
      edge = min(edge, d);
      float higher = clamp(heightAt(vCell.xy + out2 * ${ROOT3.toFixed(5)}) - vCell.z, 0.0, 1.2);
      shade -= 0.34 * higher * exp(-d * 2.6);
    }
  } else {
    edge = min(below, min(vAlong, 1.0 - vAlong) * ${SIZE.toFixed(3)});
    shade = 0.16 + 0.84 * exp(-below * 0.95);
  }

  vec3 base = top ? uFace : uSide;
  vec3 light = uAmbient * (top ? 1.0 : 0.72) * shade;
  float facing = max(dot(n, uSunDir), 0.0);
  if (facing > 0.0) light += uSun * facing * sunlight(vWorld + n * 0.03) * mix(shade, 1.0, 0.4);
  vec3 lamp = vec3(0.0);
  for (int i = 0; i < uLights; i++) {
    vec3 to = uLightPos[i] - vWorld;
    float d2 = dot(to, to);
    float reach = max(dot(n, to / sqrt(d2)), 0.0) * 0.85 + 0.15;
    lamp += uLightColor[i] * reach / (0.55 + d2 * 0.62);
  }
  vec3 c = base * light + (base * 1.7 + 0.055) * lamp * (top ? 1.0 : 0.9) * mix(shade, 1.0, 0.5);

  // The edges: a thin line, brighter where the light falls.
  float w = fwidth(edge);
  float line = 1.0 - smoothstep(w * 0.7, w * 1.9 + 0.006, edge);
  if (!top) line *= exp(-below * 0.8);
  c += uLine * line * (0.5 + 1.5 * min(dot(lamp, vec3(0.333)), 1.2));

  // A lit cell: its top shines, and the light runs down its sides.
  float power = vGlow.a;
  if (power > 0.002) {
    if (top) {
      float across = clamp(0.5 + (vLocal.x * 0.45 + vLocal.z * 0.6) / ${SIZE.toFixed(3)}, 0.0, 1.0);
      vec3 shining = mix(mix(vGlow.rgb, vec3(1.0), 0.42), vGlow.rgb * 0.86, across);
      shining += (1.0 - smoothstep(0.0, 0.05, edge)) * 0.25;
      c = mix(c, shining, power);
    } else {
      vec3 glow = vGlow.rgb;
      float shining = exp(-below * 1.15), lip = below;
      if (uLayer > 0.0 && vCell.w >= 0.0) {
        // An agent made of its versions, one on top of the other: each is a slab of light, the last one the brightest.
        float level = vWorld.y / uLayer, last = ceil(vCell.z / uLayer - 0.04) - 1.0;
        float under = max(last - floor(level), 0.0);
        glow = mix(vGlow.rgb, uSettled, min(under, 1.0));
        lip = min(below, (1.0 - fract(level)) * uLayer);
        shining = pow(0.62, under) * (0.34 + 0.66 * exp(-lip * 1.5)) * smoothstep(-0.5, 0.4, vWorld.y);
        // The joint between two of them.
        c *= 1.0 - 0.7 * power * smoothstep(0.05, 0.02, fract(level) * uLayer) * step(0.5, level);
        shining *= 1.0 - smoothstep(0.05, 0.02, fract(level) * uLayer) * step(0.5, level);
      }
      c = mix(c, glow * mix(1.0, 0.72, step(0.0, n.x)), power * 0.92 * shining);
      c += glow * power * 0.55 * shining * (1.0 - smoothstep(0.0, 0.05, lip));
    }
  }

  // The change of place from one pixel to the next is taken here: inside the test, a line would show around each icon.
  vec2 uv = vLocal.xz / 1.12 + 0.5, dx = dFdx(uv) / 4.0, dy = dFdy(uv) / 4.0;
  if (top && vCell.w >= 0.0) {
    if (all(greaterThan(uv, vec2(0.03))) && all(lessThan(uv, vec2(0.97)))) {
      vec2 tile = vec2(mod(vCell.w, 4.0), floor(vCell.w / 4.0));
      float mark = textureGrad(uIcons, (tile + uv) / 4.0, dx, dy).r;
      c = mix(c, mix(uLine * 1.15 + uFace * 0.9, uInk, smoothstep(0.25, 0.7, power)), mark * mix(0.85, 1.0, power));
    }
  }

  float away = length((vWorld.xz - uFade.xy) * vec2(0.82, 1.0));
  float fog = smoothstep(uFade.z, uFade.w, away);
  if (fog > 0.995) discard;
  color = vec4(mix(c, uFog, fog), 1.0) * (1.0 - fog);
}`;

const SPRITE_VERTEX = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aPlace;
layout(location=2) in vec4 aColor;
uniform mat4 uCamera; uniform float uAspect;
out vec2 vCorner; out vec4 vColor;
void main() {
  vec4 at = uCamera * vec4(aPlace.xyz, 1.0);
  at.xy += aCorner * aPlace.w * vec2(1.0 / uAspect, 1.0);
  vCorner = aCorner; vColor = aColor;
  gl_Position = at;
}`;
const SPRITE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vCorner; in vec4 vColor; out vec4 color;
void main() {
  float d = length(vCorner);
  if (d > 1.0) discard;
  float soft = pow(1.0 - d, 2.4);
  float core = smoothstep(0.24, 0.0, d) * step(1.5, vColor.a);
  float a = min(vColor.a, 1.0) * soft;
  color = vec4((vColor.rgb * a + core * vec3(1.0)), 0.0);
}`;

// ---- The little mathematics it needs

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => {
  const l = Math.hypot(...a) || 1;
  return a.map((v) => v / l);
};
export const mix = (a, b, t) => (Array.isArray(a) ? a.map((v, i) => v + (b[i] - v) * t) : a + (b - a) * t);
export const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
const smooth = (t) => t * t * (3 - 2 * t);

function cameraMatrix({ target, yaw, pitch, distance, view, shift }, aspect) {
  const eye = [target[0] + Math.sin(yaw) * Math.cos(pitch) * distance, target[1] + Math.sin(pitch) * distance, target[2] + Math.cos(yaw) * Math.cos(pitch) * distance];
  const back = unit(subtract(eye, target));
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  const f = 1 / Math.tan(view / 2);
  const near = 1;
  const far = 120;
  const rows = [
    [...right, -dot(right, eye)],
    [...up, -dot(up, eye)],
    [...back, -dot(back, eye)],
  ];
  // Column by column, as WebGL reads it. The shift moves the picture without turning the camera.
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const z = rows[2][c];
    m[c * 4] = (f / aspect) * rows[0][c] - shift[0] * z;
    m[c * 4 + 1] = f * rows[1][c] - shift[1] * z;
    m[c * 4 + 2] = ((far + near) / (near - far)) * z + (c === 3 ? (2 * far * near) / (near - far) : 0);
    m[c * 4 + 3] = -z;
  }
  return m;
}

/** One cell: its top, then its six sides. Position (y: 0 at the foot, 1 at the top), normal, place along the side. */
function prism() {
  const corner = (i) => {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    return [Math.cos(a) * SIZE, Math.sin(a) * SIZE];
  };
  const v = [];
  for (let i = 0; i < 6; i++) {
    const [ax, az] = corner(i);
    const [bx, bz] = corner(i + 1);
    v.push(0, 1, 0, 0, 1, 0, 0, bx, 1, bz, 0, 1, 0, 0, ax, 1, az, 0, 1, 0, 0);
    const a = (Math.PI / 3) * (i + 1);
    const [nx, nz] = [Math.cos(a), Math.sin(a)];
    const side = (x, y, z, along) => v.push(x, y, z, nx, 0, nz, along);
    side(ax, 1, az, 0), side(bx, 1, bz, 1), side(ax, 0, az, 0);
    side(bx, 1, bz, 1), side(bx, 0, bz, 1), side(ax, 0, az, 0);
  }
  return new Float32Array(v);
}

function iconSheet() {
  const tile = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = tile * 4;
  const c = canvas.getContext('2d');
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.strokeStyle = c.fillStyle = '#fff';
  c.lineCap = c.lineJoin = 'round';
  NAMES.forEach((name, i) => {
    c.save();
    c.translate((i % 4) * tile, Math.floor(i / 4) * tile);
    if (name === 'ava') {
      c.scale(tile / 40, tile / 40);
      c.translate(4, 4);
      c.fill(new Path2D('M0 27 10 5h5L5 27zM10 5h5l9 22h-5z'));
      c.fill(new Path2D('M19 27 27 5h5l-8 22z'));
    } else {
      c.scale(tile / 30, tile / 30);
      c.translate(3, 3);
      c.lineWidth = 1.7;
      c.stroke(new Path2D(ICONS[name]));
    }
    c.restore();
  });
  return canvas;
}

/**
 * @param canvas where to draw
 * @param options.rows, options.columns the size of the field
 * @param options.agents { name: { row, column, icon } }: the cells that have a name
 * @param options.relief how uneven the field is at rest
 * @param options.layer how thick a version is, for agents that show theirs
 */
export function createHive(canvas, { rows, columns, agents, relief = 0.5, layer = 0, maxDensity = 2 }) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!gl) return null;

  const program = (vertex, fragment) => {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
    const places = new Map();
    return { p, at: (name) => places.get(name) ?? (places.set(name, gl.getUniformLocation(p, name)), places.get(name)) };
  };
  const attribute = (index, size, stride, offset, each) => {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
    if (each) gl.vertexAttribDivisor(index, 1);
  };

  const count = rows * columns;
  const cells = Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    const column = i % columns;
    const x = ROOT3 * (column + (row & 1) / 2);
    const z = 1.5 * row;
    // Two waves and a grain that depends only on the place: the same field at each visit.
    const grain = Math.abs(Math.sin(row * 127.1 + column * 311.7) * 43758.5453) % 1;
    return { x, z, rest: relief * (Math.sin(x * 0.42 + row * 0.5) * 0.3 + Math.cos(z * 0.37 - x * 0.21) * 0.3 + (grain - 0.5) * 0.75), grain, icon: -1, y: 0, rise: 0, power: 0, color: VIOLET, wantedRise: 0, wantedPower: 0, wantedColor: VIOLET, pushed: 0 };
  });
  const named = {};
  for (const [name, { row, column, icon }] of Object.entries(agents)) {
    const cell = cells[row * columns + column];
    cell.icon = NAMES.indexOf(icon ?? name);
    named[name] = cell;
    // Its versions are counted from the ground.
    if (layer && cell.icon >= 0) cell.stacked = true;
  }
  const cellData = new Float32Array(count * 8);
  cells.forEach((c, i) => cellData.set([c.x, c.z, 0, c.icon], i * 8));

  let cellProgram, spriteProgram, cellArray, spriteArray, cellBuffer, spriteBuffer, heightTexture;
  const heights = new Float32Array(count);
  const spriteData = new Float32Array(SPRITES * 8);
  const prepare = () => {
    cellProgram = program(CELLS_VERTEX, CELLS_FRAGMENT);
    spriteProgram = program(SPRITE_VERTEX, SPRITE_FRAGMENT);

    cellArray = gl.createVertexArray();
    gl.bindVertexArray(cellArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, prism(), gl.STATIC_DRAW);
    attribute(0, 3, 7, 0), attribute(1, 3, 7, 3), attribute(2, 1, 7, 6);
    cellBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cellBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, cellData.byteLength, gl.DYNAMIC_DRAW);
    attribute(3, 4, 8, 0, true), attribute(4, 4, 8, 4, true);

    spriteArray = gl.createVertexArray();
    gl.bindVertexArray(spriteArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    attribute(0, 2, 2, 0);
    spriteBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, spriteData.byteLength, gl.DYNAMIC_DRAW);
    attribute(1, 4, 8, 0, true), attribute(2, 4, 8, 4, true);

    heightTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, heightTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, columns, rows, 0, gl.RED, gl.FLOAT, null);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, iconSheet());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const sharper = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharper) gl.texParameterf(gl.TEXTURE_2D, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  };
  prepare();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => (prepare(), hive.draw()));

  let time = 0;
  const loop = frames((dt) => (step(dt), hive.draw()));
  let still = false;
  let ripples = [];
  let flights = [];
  let matrix;

  const hive = {
    camera: { target: [0, 0, 0], yaw: 0, pitch: 0.6, distance: 20, view: 0.5, shift: [0, 0] },
    // The light and the colors: replaced by the page (the night of the top, the hours of the day).
    look: {
      face: [0.105, 0.122, 0.24], side: [0.075, 0.088, 0.19], line: [0.3, 0.27, 0.5], ink: [0.04, 0.05, 0.125], fog: [0.039, 0.051, 0.125],
      ambient: [0.62, 0.62, 0.72], sun: [0.5, 0.5, 0.68], sunDirection: [-0.5, 0.62, 0.35], shadow: 0.7, fade: [0, 0, 6, 12], halo: 1, settled: BLUE,
    },
    /** Between 0 (flat) and 1: the field rises when the page opens. */
    grown: 1,
    /** Where the pointer is on the ground, or null. */
    pointer: null,
    onframe: null,
    agent: (name) => named[name],

    light(name, color, { power = 1, rise = 0.75 } = {}) {
      Object.assign(named[name], { wantedColor: color, wantedPower: power, wantedRise: rise });
      if (named[name].power < 0.05) named[name].color = color;
    },
    dim(name) {
      Object.assign(named[name], { wantedPower: 0, wantedRise: 0 });
    },
    ripple(name, color, strength = 1) {
      ripples.push({ x: named[name].x, z: named[name].z, color, strength, start: time });
    },
    /** A task that goes from one cell to another. Resolved when it lands. */
    fly(from, to, color, seconds = 1.1) {
      return new Promise((done) => flights.push({ from: named[from], to: named[to], color, seconds, start: time, done }));
    },
    /** Where a cell is on the canvas, in CSS pixels. */
    place(name, above = 0) {
      const { x, y, z } = named[name];
      return hive.project([x, y + above, z]);
    },
    project([x, y, z]) {
      const m = matrix;
      if (!m) return [0, 0];
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * canvas.clientWidth, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * canvas.clientHeight];
    },
    /** The place on the ground under a point of the canvas (from -1 to 1). */
    ground(px, py) {
      const { target, yaw, pitch, distance, view, shift } = hive.camera;
      const eye = [target[0] + Math.sin(yaw) * Math.cos(pitch) * distance, target[1] + Math.sin(pitch) * distance, target[2] + Math.cos(yaw) * Math.cos(pitch) * distance];
      const back = unit(subtract(eye, target));
      const right = unit(cross([0, 1, 0], back));
      const up = cross(back, right);
      const h = Math.tan(view / 2);
      const [a, b] = [(px - shift[0]) * h * (canvas.clientWidth / canvas.clientHeight), (py - shift[1]) * h];
      const ray = [0, 1, 2].map((i) => right[i] * a + up[i] * b - back[i]);
      if (ray[1] > -0.02) return null;
      const t = -eye[1] / ray[1];
      return [eye[0] + ray[0] * t, eye[2] + ray[2] * t];
    },
    start: loop.start,
    stop: loop.stop,
    /** A single picture, everything already in its place: for those who prefer less movement. */
    settle() {
      still = true;
      for (const f of flights.splice(0)) f.done();
      ripples = [];
      step(0);
      still = false;
      hive.draw();
    },
    draw,
  };

  function step(dt) {
    time += dt;
    const near = still ? 1 : 1 - Math.exp(-dt * 4.2);
    const quick = still ? 1 : 1 - Math.exp(-dt * 7);
    ripples = ripples.filter((r) => time - r.start < 3);
    const pointer = hive.pointer;
    for (const c of cells) {
      c.power += (c.wantedPower - c.power) * near;
      c.rise += (c.wantedRise - c.rise) * near;
      if (c.color !== c.wantedColor) c.color = c.power < 0.02 ? c.wantedColor : mix(c.color, c.wantedColor, near);
      const push = pointer ? 0.5 * Math.exp(-((c.x - pointer[0]) ** 2 + (c.z - pointer[1]) ** 2) / 3.2) : 0;
      c.pushed += (push - c.pushed) * quick;
      if (c.stacked) {
        c.y = c.rise * hive.grown;
        c.wave = 0;
        c.waveColor = null;
        continue;
      }
      const breath = still ? 0 : Math.sin(time * 0.7 + c.x * 0.5 + c.z * 0.33) * 0.07 * relief;
      c.wave = 0;
      c.waveColor = null;
      for (const r of ripples) {
        const age = time - r.start;
        const d = Math.hypot(c.x - r.x, c.z - r.z);
        const crest = Math.exp(-((d - age * 6.5) ** 2) / 1.1) * r.strength * Math.exp(-age * 1.15) * Math.min(1, d);
        c.wave += crest * 0.55;
        if (crest > 0.02 && (!c.waveColor || crest > c.waveColor[3])) c.waveColor = [...r.color, crest];
      }
      c.y = (c.rest + breath + c.pushed) * hive.grown + c.rise + c.wave;
    }
    flights = flights.filter((f) => {
      f.t = clamp((time - f.start) / f.seconds);
      if (f.t < 1) return true;
      f.done();
      return false;
    });
    hive.onframe?.(time, dt);
  }

  function draw() {
    const density = Math.min(maxDensity, window.devicePixelRatio || 1) * loop.fineness;
    const [width, height] = [Math.round(canvas.clientWidth * density), Math.round(canvas.clientHeight * density)];
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const { look } = hive;
    const aspect = width / height;
    matrix = cameraMatrix(hive.camera, aspect);

    const lights = [];
    cells.forEach((c, i) => {
      // Written number by number: this runs for every cell, at every frame.
      const o = i * 8;
      const wave = c.waveColor;
      const glow = c.power > 0.01 ? c.color : wave;
      cellData[o + 2] = c.y;
      if (glow) (cellData[o + 4] = glow[0]), (cellData[o + 5] = glow[1]), (cellData[o + 6] = glow[2]);
      cellData[o + 7] = c.power > 0.01 ? c.power : wave ? Math.min(0.55, wave[3] * 0.6) : 0;
      heights[i] = c.y;
      if (c.power > 0.02) lights.push({ at: [c.x, c.y + 0.55, c.z], color: c.color, power: c.power * 1.25 });
      // Its foot lights the field around it.
      if (c.stacked && c.power > 0.02) lights.push({ at: [c.x, 1, c.z], color: look.settled, power: c.power * 0.9 });
    });

    let sprites = 0;
    const sprite = (at, size, color, alpha) => {
      if (sprites < SPRITES) spriteData.set([...at, size, ...color, alpha], sprites++ * 8);
    };
    const scale = 1 / Math.tan(hive.camera.view / 2);
    for (const l of lights) sprite([l.at[0], l.at[1] - 0.45, l.at[2]], 3.1 * scale, l.color, 0.36 * Math.min(1, l.power) * look.halo);
    for (const f of flights) {
      const along = (t) => {
        const e = smooth(clamp(t));
        const far = Math.hypot(f.to.x - f.from.x, f.to.z - f.from.z);
        return [mix(f.from.x, f.to.x, e), mix(f.from.y, f.to.y, e) + 0.35 + Math.sin(e * Math.PI) * (0.7 + far * 0.2), mix(f.from.z, f.to.z, e)];
      };
      for (let i = 14; i > 0; i--) {
        const t = f.t - i * 0.016;
        if (t > 0) sprite(along(t), (0.34 - i * 0.016) * scale, f.color, 0.5 * (1 - i / 15));
      }
      const here = along(f.t);
      sprite(here, 0.62 * scale, f.color, 1.6);
      lights.push({ at: here, color: f.color, power: 0.75 });
    }
    lights.sort((a, b) => b.power - a.power).splice(LIGHTS);

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const { p, at } = cellProgram;
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, heightTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows, gl.RED, gl.FLOAT, heights);
    gl.uniform1i(at('uHeights'), 0);
    gl.uniform1i(at('uIcons'), 1);
    gl.uniformMatrix4fv(at('uCamera'), false, matrix);
    gl.uniform2f(at('uGrid'), rows, columns);
    for (const [name, value] of [['uFace', look.face], ['uSide', look.side], ['uLine', look.line], ['uInk', look.ink], ['uFog', look.fog], ['uAmbient', look.ambient], ['uSun', look.sun], ['uSunDir', unit(look.sunDirection)]]) gl.uniform3fv(at(name), value);
    gl.uniform1f(at('uShadow'), look.shadow);
    gl.uniform4fv(at('uFade'), look.fade);
    gl.uniform1f(at('uLayer'), layer);
    gl.uniform3fv(at('uSettled'), look.settled);
    gl.uniform1i(at('uLights'), lights.length);
    if (lights.length) {
      gl.uniform3fv(at('uLightPos'), lights.flatMap((l) => l.at));
      gl.uniform3fv(at('uLightColor'), lights.flatMap((l) => l.color.map((v) => v * l.power * look.halo)));
    }
    gl.bindVertexArray(cellArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, cellBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, cellData);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 54, count);

    if (sprites) {
      gl.useProgram(spriteProgram.p);
      gl.uniformMatrix4fv(spriteProgram.at('uCamera'), false, matrix);
      gl.uniform1f(spriteProgram.at('uAspect'), aspect);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindVertexArray(spriteArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, spriteData.subarray(0, sprites * 8));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites);
      gl.depthMask(true);
    }
    gl.bindVertexArray(null);
  }

  step(0);
  return hive;
}
