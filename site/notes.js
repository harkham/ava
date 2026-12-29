// The notes of the notebook, in the section on memory: sheets of paper on a desk at night. The ones the chosen agent
// receives lie face up, in its light. The others turn over: their back has the pattern that hides a letter inside its
// envelope. WebGL 2 without a library: each sheet bends as it turns, and one shadow map gives it its weight. The words
// are those of the page (memory.js), drawn on the paper.
//
// createNotes() returns null when WebGL 2 is missing.

import { frames } from './frames.js';
import { clamp, mix } from './hive.js';
import { looking, multiply, unit } from './vault.js';

/** Half the width and half the height of a sheet. */
const HALF = [0.75, 0.5];
/** Two columns and three rows, laid down by hand: x, y, how far each is turned, and the corner that lifts. */
const PLACES = [
  [-0.83, 1.13, 0.035, 1, -1], [0.85, 1.17, -0.045, -1, 1],
  [-0.87, 0.0, -0.03, 1, 1], [0.81, 0.03, 0.05, 1, -1],
  [-0.8, -1.14, 0.055, -1, -1], [0.87, -1.12, -0.025, 1, 1],
];
/** What the page asks to see: the sheets, and a little of the desk around them. */
const AREA = [3.44, 3.5];
const TILT = -0.4;
const DISTANCE = 9;
const TURNING = 0.85;
/** The texture of a sheet, in pixels. */
const PAGE = [960, 640];
const SHADOWS = 1536;

const VIOLET = [0.5, 0.36, 1];
const BLUE = [0.12, 0.5, 1];
const SUN = unit([-0.55, 0.62, 1.05]);
const SUN_CAMERA = multiply(new Float32Array([1 / 3.4, 0, 0, 0, 0, 1 / 3.4, 0, 0, 0, 0, -1 / 5, 0, 0, 0, 0, 1]), looking([0, 0, 0], SUN));

// Where a point of a sheet is. It turns over around its height, held by one side, and bends as paper does.
const SHEET = `
const vec2 HALF = vec2(${HALF.join(', ')});
uniform vec4 uPlace;   // x, y, how far it is turned, and its height on the desk
uniform vec2 uTurn;    // from 0 (face up) to 1 (face down), and the side it goes to
uniform vec2 uCorner;
vec3 sheet(vec2 at) {
  vec2 p = at * HALF;
  float a = uTurn.x * 3.14159265, up = sin(a), bend = up * 1.25 + 0.0001;
  vec3 q = vec3(sin(bend * p.x) / bend, p.y, (1.0 - cos(bend * p.x)) / bend);
  float corner = max(dot(at, uCorner) * 0.5 - 0.3, 0.0);
  q.z += (corner * corner * 0.34 + (1.0 + at.x * uCorner.x) * 0.006) * cos(a);
  a *= uTurn.y;
  q = vec3(cos(a) * q.x + sin(a) * q.z, q.y, cos(a) * q.z - sin(a) * q.x);
  q.z += up * (HALF.x + 0.22) + uPlace.w;
  float c = cos(uPlace.z), s = sin(uPlace.z);
  return vec3(uPlace.xy + vec2(c * q.x - s * q.y, s * q.x + c * q.y), q.z);
}`;

const SHEET_VERTEX = `#version 300 es
layout(location=0) in vec2 aAt;
uniform mat4 uCamera, uSunCamera;
out vec3 vWorld, vNormal; out vec2 vAt; out vec4 vSun;
${SHEET}
void main() {
  vWorld = sheet(aAt);
  vNormal = normalize(cross(sheet(aAt + vec2(0.02, 0.0)) - vWorld, sheet(aAt + vec2(0.0, 0.02)) - vWorld));
  vAt = aAt;
  vSun = uSunCamera * vec4(vWorld, 1.0);
  gl_Position = uCamera * vec4(vWorld, 1.0);
}`;

const SHADOW_VERTEX = `#version 300 es
layout(location=0) in vec2 aAt;
uniform mat4 uSunCamera;
${SHEET}
void main() { gl_Position = uSunCamera * vec4(sheet(aAt), 1.0); }`;

const SHADOW_FRAGMENT = `#version 300 es
precision mediump float;
void main() {}`;

const DESK_VERTEX = `#version 300 es
layout(location=0) in vec2 aAt;
uniform mat4 uCamera, uSunCamera;
out vec3 vWorld; out vec4 vSun;
void main() {
  vWorld = vec3(aAt * 6.5, 0.0);
  vSun = uSunCamera * vec4(vWorld, 1.0);
  gl_Position = uCamera * vec4(vWorld, 1.0);
}`;

/** The lamp above the desk, and its shadows. */
const LIGHT = `
precision highp float;
precision highp sampler2DShadow;
uniform sampler2DShadow uShadows;
uniform vec3 uEye, uTone;
const vec3 LAMP = vec3(-1.7, 2.3, 3.5), WHITE = vec3(0.88, 0.84, 1.0);
float random(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float grain(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(random(i), random(i + vec2(1, 0)), f.x), mix(random(i + vec2(0, 1)), random(i + vec2(1, 1)), f.x), f.y);
}
float shadow(vec4 sun, float bias, float wide) {
  vec3 p = sun.xyz * 0.5 + 0.5;
  if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
  float sum = 0.0, turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831;
  for (int i = 0; i < 20; i++) {
    float r = sqrt((float(i) + 0.5) / 20.0) * wide, a = turn + float(i) * 2.39996;
    sum += texture(uShadows, vec3(p.xy + r * vec2(cos(a), sin(a)), p.z - bias));
  }
  return sum / 20.0;
}
/** What the lamp gives at this place: a pool in the middle of the desk. */
float pool(vec3 at) {
  vec2 d = (at.xy - vec2(-0.1, 0.25)) * vec2(0.40, 0.36);
  return exp(-dot(d, d) * 1.5);
}`;

const SHEET_FRAGMENT = `#version 300 es
${LIGHT}
precision highp sampler2DArray;
in vec3 vWorld, vNormal; in vec2 vAt; in vec4 vSun;
uniform sampler2DArray uPages;
uniform float uPage, uRead, uSweep;
out vec4 color;
void main() {
  bool front = gl_FrontFacing;
  vec3 n = normalize(vNormal) * (front ? 1.0 : -1.0), v = normalize(uEye - vWorld), l = normalize(LAMP - vWorld);
  vec2 at = vAt * 0.5 + 0.5;
  float fibre = grain(vAt * vec2(150.0, 100.0)) * 0.5 + grain(vAt * vec2(46.0, 330.0)) * 0.5;
  vec3 paper = vec3(0.84, 0.85, 0.97) * (0.93 + 0.09 * fibre);
  if (front) paper *= texture(uPages, vec3(at.x, 1.0 - at.y, uPage)).rgb;
  else {
    // The inside of an envelope: fine crossed strokes, up to a plain edge.
    vec2 p = vAt * ${`vec2(${HALF.join(', ')})`} * 30.0;
    vec2 cell = fract(p) - 0.5; float odd = mod(floor(p.x) + floor(p.y), 2.0);
    float stroke = abs(odd > 0.5 ? cell.x + cell.y : cell.x - cell.y), soft = fwidth(p.x) * 0.9;
    float inside = smoothstep(0.0, 0.012, 0.93 - max(abs(vAt.x) * 1.02, abs(vAt.y)));
    paper *= mix(vec3(1.0), vec3(0.24, 0.20, 0.62), (1.0 - smoothstep(0.17 - soft, 0.17 + soft, stroke)) * inside * 0.8);
    paper *= vec3(0.46, 0.44, 0.78);
  }
  float lit = shadow(vSun, 0.0035, 0.0052), facing = max(dot(n, l), 0.0);
  // Paper lets some of the light through from behind.
  float through = max(-dot(n, l), 0.0) * 0.32;
  vec3 c = paper * (vec3(0.040, 0.040, 0.105) + WHITE * (facing * lit * 1.18 + through) * pool(vWorld) * mix(0.42, 1.0, uRead));
  c += paper * uTone * uRead * 0.16;
  // The light that reads it, from the first line to the last.
  float line = (1.0 - at.y) - uSweep;
  c += paper * uTone * (front ? 1.0 : 0.0) * (exp(-line * line * 260.0) * 1.7 + smoothstep(-0.34, 0.0, line) * step(line, 0.0) * 0.32);
  c += WHITE * pow(max(dot(n, normalize(l + v)), 0.0), 26.0) * 0.035 * lit;
  color = vec4(pow(c, vec3(1.0 / 2.2)), 1.0);
}`;

const DESK_FRAGMENT = `#version 300 es
${LIGHT}
in vec3 vWorld; in vec4 vSun;
uniform vec4 uSheets[6];   // x, y, how far it is turned, and how much its agent reads it
out vec4 color;
void main() {
  vec2 p = vWorld.xy;
  // Leather: a fine relief that the lamp brushes.
  float e = 0.004, h = grain(p * 58.0) * 0.5 + grain(p * 131.0) * 0.5;
  vec2 slope = vec2(grain((p + vec2(e, 0)) * 58.0) * 0.5 + grain((p + vec2(e, 0)) * 131.0) * 0.5, grain((p + vec2(0, e)) * 58.0) * 0.5 + grain((p + vec2(0, e)) * 131.0) * 0.5) - h;
  vec3 n = normalize(vec3(-slope * 0.8, 1.0)), v = normalize(uEye - vWorld), l = normalize(LAMP - vWorld);
  float lit = shadow(vSun, 0.0015, 0.0085), light = pool(vWorld);
  vec3 c = vec3(0.060, 0.056, 0.150) * (0.10 + max(dot(n, l), 0.0) * lit * light * 1.25);
  c += WHITE * pow(max(dot(n, normalize(l + v)), 0.0), 22.0) * 0.075 * lit * light;
  float glow = 0.0;
  for (int i = 0; i < 6; i++) {
    float co = cos(uSheets[i].z), s = sin(uSheets[i].z);
    vec2 d = p - uSheets[i].xy; d = vec2(co * d.x + s * d.y, co * d.y - s * d.x);
    glow += uSheets[i].w * exp(-length(max(abs(d) - vec2(${HALF.join(', ')}), 0.0)) * 7.0);
  }
  c += uTone * glow * (0.13 + max(dot(n, l), 0.0) * 0.10);
  // It fades into the night of the page.
  float there = 1.0 - smoothstep(0.55, 1.0, length((p - vec2(0.0, 0.05)) * vec2(0.335, 0.33)));
  color = vec4(pow(c, vec3(1.0 / 2.2)) * there, there);
}`;

/** The words of a note on its paper: `{ title, text, readers }`. */
function drawPage(context, note) {
  const [width, height] = PAGE;
  const side = 66;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.textBaseline = 'alphabetic';
  const write = (text, font, color, y, step) => {
    context.font = font;
    context.fillStyle = color;
    let line = '';
    for (const word of text.split(' ')) {
      const longer = line ? `${line} ${word}` : word;
      if (line && context.measureText(longer).width > width - side * 2) {
        context.fillText(line, side, y);
        y += step;
        line = word;
      } else line = longer;
    }
    context.fillText(line, side, y);
    return y + step;
  };
  const y = write(note.title, "expanded 700 88px Archivo, 'Helvetica Neue', sans-serif", '#0a0c26', 150, 94);
  write(note.text, "480 70px Archivo, 'Helvetica Neue', sans-serif", '#1d2046', y + 16, 84);
  context.fillStyle = '#c9cbe6';
  context.fillRect(side, height - 122, width - side * 2, 3);
  write(note.readers, "580 48px Archivo, 'Helvetica Neue', sans-serif", '#4a2fc0', height - 50, 54);
}

export function createNotes(canvas, notes, { maxDensity = 2 } = {}) {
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
  const flat = (points) => {
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return { array, count: points.length / 2 };
  };

  // Fine enough along its width for a smooth bend.
  const [across, along] = [32, 12];
  const mesh = [];
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < along; j++) {
      const [x0, x1, y0, y1] = [(i / across) * 2 - 1, ((i + 1) / across) * 2 - 1, (j / along) * 2 - 1, ((j + 1) / along) * 2 - 1];
      mesh.push(x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1);
    }
  }

  let paper, shade, desk, leaf, ground, pages, shadows, shadowFrame;
  const drawPages = () => {
    const ink = Object.assign(document.createElement('canvas'), { width: PAGE[0], height: PAGE[1] });
    const context = ink.getContext('2d', { willReadFrequently: true });
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pages);
    notes.forEach((note, i) => {
      drawPage(context, note);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, PAGE[0], PAGE[1], 1, gl.RGBA, gl.UNSIGNED_BYTE, ink);
    });
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  };
  const prepare = () => {
    paper = program(SHEET_VERTEX, SHEET_FRAGMENT);
    shade = program(SHADOW_VERTEX, SHADOW_FRAGMENT);
    desk = program(DESK_VERTEX, DESK_FRAGMENT);
    leaf = flat(mesh);
    ground = flat([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    pages = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pages);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 9, gl.SRGB8_ALPHA8, PAGE[0], PAGE[1], notes.length);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, side, gl.CLAMP_TO_EDGE);
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharp) gl.texParameterf(gl.TEXTURE_2D_ARRAY, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    drawPages();
    shadows = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadows);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOWS, SHADOWS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, side, gl.LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    shadowFrame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadows, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  prepare();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', () => (prepare(), draw()));

  const loop = frames((dt) => (step(dt), draw()));
  let time = 0;
  let tone = VIOLET;
  let wantedTone = VIOLET;
  const now = { yaw: 0, rise: 0 };
  const wanted = { yaw: 0, rise: 0 };
  // For each sheet: how far it is turned over, where it goes from when, how much it is lit, and when it is read.
  const sheets = notes.map(() => ({ turned: 0, from: 0, to: 0, at: 0, read: 1, readAt: Infinity }));

  const scene = {
    /** The part of the canvas that the sheets fill, in CSS pixels: its middle and its size. */
    frame: { x: 0, y: 0, width: 400, height: 400 },
    /** Which notes are received, one yes or no for each, and whether it is an agent that reads or you. */
    show(received, agent) {
      wantedTone = agent ? BLUE : VIOLET;
      let turning = 0;
      let reading = 0;
      sheets.forEach((sheet, i) => {
        const to = received[i] ? 0 : 1;
        if (to !== sheet.to) Object.assign(sheet, { from: sheet.turned, to, at: time + turning++ * 0.11 });
        sheet.readAt = received[i] ? time + 0.55 + reading++ * 0.32 : Infinity;
      });
    },
    /** The fonts of the page have arrived: the words are drawn again. */
    rewrite: () => (drawPages(), draw()),
    /** The pointer, from -1 to 1: the desk turns a little towards it. */
    look(x, y) {
      wanted.yaw = x * 0.1;
      wanted.rise = y * 0.06;
    },
    start: loop.start,
    stop: loop.stop,
    /** As asked, at once. */
    settle() {
      tone = wantedTone;
      for (const sheet of sheets) Object.assign(sheet, { turned: sheet.to, from: sheet.to, read: 1 - sheet.to, readAt: Infinity });
      draw();
    },
    draw,
  };

  function step(dt) {
    time += dt;
    const near = 1 - Math.exp(-dt * 3);
    for (const key of ['yaw', 'rise']) now[key] += (wanted[key] - now[key]) * near;
    tone = mix(tone, wantedTone, 1 - Math.exp(-dt * 6));
    for (const sheet of sheets) {
      const t = clamp((time - sheet.at) / TURNING);
      sheet.turned = sheet.from + (sheet.to - sheet.from) * t * t * (3 - 2 * t);
      sheet.read += (1 - sheet.to - sheet.read) * (1 - Math.exp(-dt * 5));
    }
  }

  function draw() {
    const density = Math.min(maxDensity, window.devicePixelRatio || 1) * loop.fineness;
    const [wide, high] = [canvas.clientWidth, canvas.clientHeight];
    const [width, height] = [Math.round(wide * density), Math.round(high * density)];
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });

    const { x, y, width: room, height: tall } = scene.frame;
    const yaw = now.yaw + Math.sin(time * 0.3) * 0.025;
    const pitch = TILT + now.rise + Math.sin(time * 0.23 + 1) * 0.012;
    const back = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const eye = back.map((v) => v * DISTANCE);
    const unitSize = Math.min(room / AREA[0], tall / (AREA[1] * Math.cos(TILT)));
    const zoom = (unitSize * DISTANCE) / (high / 2);
    const [low, far] = [2, 20];
    const [sx, sy] = [(x / wide) * 2 - 1, 1 - (y / high) * 2];
    const lens = new Float32Array([(zoom * high) / wide, 0, 0, 0, 0, zoom, 0, 0, -sx, -sy, (far + low) / (low - far), -1, 0, 0, (2 * far * low) / (low - far), 0]);
    const camera = multiply(lens, looking(eye, back));

    const lay = (p, i) => {
      const [left, up, turn, cx, cy] = PLACES[i];
      gl.uniform4f(p.at('uPlace'), left, up, turn, 0.006 + i * 0.001);
      gl.uniform2f(p.at('uTurn'), sheets[i].turned, i % 2 ? 1 : -1);
      gl.uniform2f(p.at('uCorner'), cx, cy);
      gl.drawArrays(gl.TRIANGLES, 0, leaf.count);
    };

    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFrame);
    gl.viewport(0, 0, SHADOWS, SHADOWS);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(shade.p);
    gl.uniformMatrix4fv(shade.at('uSunCamera'), false, SUN_CAMERA);
    gl.bindVertexArray(leaf.array);
    for (let i = 0; i < notes.length; i++) lay(shade, i);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const light = ({ p, at }) => {
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, shadows);
      gl.uniform1i(at('uShadows'), 0);
      gl.uniformMatrix4fv(at('uCamera'), false, camera);
      gl.uniformMatrix4fv(at('uSunCamera'), false, SUN_CAMERA);
      gl.uniform3fv(at('uEye'), eye);
      gl.uniform3fv(at('uTone'), tone);
    };

    light(desk);
    gl.uniform4fv(desk.at('uSheets[0]'), notes.flatMap((_, i) => [...PLACES[i].slice(0, 3), sheets[i].read * (1 - Math.sin(sheets[i].turned * Math.PI) * 0.8)]));
    gl.bindVertexArray(ground.array);
    gl.drawArrays(gl.TRIANGLES, 0, ground.count);

    light(paper);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pages);
    gl.uniform1i(paper.at('uPages'), 1);
    gl.bindVertexArray(leaf.array);
    for (let i = 0; i < notes.length; i++) {
      gl.uniform1f(paper.at('uPage'), i);
      gl.uniform1f(paper.at('uRead'), sheets[i].read);
      const passing = (time - sheets[i].readAt) / 0.85;
      gl.uniform1f(paper.at('uSweep'), passing > 0 && passing < 1 ? passing * 1.7 - 0.2 : -9);
      lay(paper, i);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
  }

  return scene;
}
