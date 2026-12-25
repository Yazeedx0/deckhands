// Draws the agents' characters: node web/art/render.ts [--quick] [--roles=qa,backend] [--to=folder]
// Everything is path-traced here once, so the app itself only shows small pictures.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { POSES, ROLES, type Pose, type Role } from '../src/characters.ts';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const quick = process.argv.includes('--quick');
const roles = (option('roles')?.split(',') ?? ROLES) as Role[];
const folder = resolve(option('to') ?? here('../src/characters'));

/** A picture is drawn at this size and made smaller. 256 and 96 both fit into it evenly. */
const SIZE = 768;
const [PASSES, SAMPLES] = quick ? [3, 4] : [24, 6];

const COLORS: Record<Role, string> = {
  orchestrator: '#b39ae6', backend: '#86b4ee', frontend: '#f7a99a', qa: '#93dcb4', product: '#f5ac5e', devops: '#6fc7c6', helper: '#e2cda8',
  writer: '#f4d873', security: '#a07a9c', data: '#6f74d6', sprout: '#9aab62', cloud: '#c3cede', berry: '#e0628a',
};

type Point = [number, number, number];
type Look = {
  yaw: number; lean: number; squash: number; nod: number;
  /** From the shoulder. x points away from the body. Left is on the left of the picture. */
  left: [elbow: Point, hand: Point]; right: [elbow: Point, hand: Point];
  eye: 'open' | 'closed' | 'happy'; eyeSize: number; lid: [open: number, slant: number, x: number, y: number];
  mouth: [kind: number, width: number, bend: number, y: number]; brow: [shown: number, slant: number, height: number];
};
const DOWN: Look['left'] = [[0.065, -0.07, 0.04], [0.115, -0.165, 0.09]];
const REST: Look = {
  yaw: 0.13, lean: 0, squash: 1, nod: 0, left: DOWN, right: DOWN, eye: 'open', eyeSize: 1, lid: [1, 0, 0, 0], mouth: [0, 0.058, 0.034, 0], brow: [0, 0, 0],
};
const LOOKS: Record<Pose, Look> = {
  rest: REST,
  blink: { ...REST, eye: 'closed' },
  think: { ...REST, yaw: 0.26, lean: 0.07, left: DOWN, right: [[0.0, -0.17, 0.30], [-0.27, 0.0, 0.525]], lid: [1, 0, 0.045, 0.055], mouth: [0, 0.036, 0.006, 0.01] },
  focus: { ...REST, yaw: 0.05, left: [[0.03, -0.07, 0.24], [-0.13, -0.10, 0.46]], right: [[0.03, -0.07, 0.24], [-0.13, -0.10, 0.46]], nod: -0.03, eyeSize: 1.08, lid: [0.80, 0.09, 0, -0.030], mouth: [0, 0.032, 0.012, 0.010] },
  talk: { ...REST, yaw: 0.17, lean: -0.02, right: [[0.13, 0.03, 0.08], [0.26, 0.13, 0.17]], mouth: [2, 0.056, 0.078, 0.0] },
  sleep: { ...REST, yaw: 0.10, squash: 0.93, nod: -0.035, eye: 'closed', eyeSize: 1.1, mouth: [0, 0.024, 0.010, 0] },
  happy: { ...REST, yaw: 0.10, squash: 1.025, left: [[0.12, 0.10, 0.03], [0.22, 0.29, 0.05]], right: [[0.12, 0.10, 0.03], [0.22, 0.29, 0.05]], eye: 'happy', mouth: [2, 0.078, 0.092, 0.005] },
  worried: { ...REST, yaw: 0.08, squash: 0.975, left: [[0.03, -0.08, 0.22], [-0.17, -0.02, 0.44]], right: [[0.03, -0.08, 0.22], [-0.17, -0.02, 0.44]], eyeSize: 1.02, lid: [0.82, 0.5, 0, -0.01], mouth: [0, 0.044, -0.034, -0.01], brow: [1, 0.55, 0.135] },
  ask: { ...REST, yaw: 0.0, lean: 0.02, left: [[0.09, 0.13, 0.03], [0.13, 0.43, 0.05]], eyeSize: 1.1, lid: [1, 0, 0, 0.01], mouth: [1, 0.030, 0.036, 0] },
  stuck: { ...REST, yaw: -0.22, lean: -0.035, squash: 0.95, nod: -0.015, left: [[0.035, -0.10, 0.04], [0.045, -0.22, 0.07]], right: [[0.035, -0.10, 0.04], [0.045, -0.22, 0.07]], lid: [0.70, 0.10, -0.06, 0], mouth: [0, 0.046, 0, -0.01] },
};

const linear = (hex: string) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] }).catch(() => chromium.launch());
const page = await browser.newPage();
page.on('console', (message) => console.log(message.text()));
await page.evaluate(({ shader, size }) => {
  const gl = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('webgl2')!;
  if (!gl?.getExtension('EXT_color_buffer_float')) throw new Error('This computer cannot draw the characters: WebGL 2 with float buffers is missing');
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0, 1); }'], [gl.FRAGMENT_SHADER, shader]] as const) {
    const part = gl.createShader(type)!;
    gl.shaderSource(part, source); gl.compileShader(part);
    if (!gl.getShaderParameter(part, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(part)!);
    gl.attachShader(program, part);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  gl.viewport(0, 0, size, size);
  const buffers = [0, 1].map(() => {
    const texture = gl.createTexture()!, frame = gl.createFramebuffer()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, size, size);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, frame };
  });
  const drawn: Float32Array[] = [];
  Object.assign(window, {
    /** Keeps the sum of all samples: light times coverage, and coverage. */
    draw(values: Record<string, { type: string; value: number[] }>, passes: number) {
      for (const [name, { type, value }] of Object.entries(values)) (gl as unknown as Record<string, (at: WebGLUniformLocation | null, value: number[]) => void>)[`uniform${type}v`]!(gl.getUniformLocation(program, name), value);
      for (let pass = 0; pass < passes; pass++) {
        gl.uniform1i(gl.getUniformLocation(program, 'uPass'), pass);
        gl.bindTexture(gl.TEXTURE_2D, buffers[pass % 2]!.texture);
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[(pass + 1) % 2]!.frame);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.finish();
      }
      const all = new Float32Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, all);
      drawn.push(all);
    },
    /** A blink is the resting picture with other eyes, so that nothing else flickers. box is in parts of the picture, from the top. */
    keepOnly(index: number, from: number, [left, top, right, bottom]: number[]) {
      const [a, b] = [drawn[index]!, drawn[from]!];
      const edge = (v: number, low: number, high: number) => Math.min(1, Math.max(0, Math.min(v - low, high - v) / 0.015));
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const part = Math.min(edge(x / size, left!, right!), edge(1 - y / size, top!, bottom!));
        for (let c = 0, i = (y * size + x) * 4; c < 4; c++, i++) a[i] = b[i]! * (1 - part) + a[i]! * part;
      }
    },
    async sheet(cell: number, samples: number, quality: number) {
      const step = size / cell;
      const canvas = Object.assign(document.createElement('canvas'), { width: cell * drawn.length, height: cell });
      const context = canvas.getContext('2d')!;
      // Bends the brightest parts softly instead of cutting them off, and keeps the color.
      const tone = (v: number) => { const x = v * 0.80; return Math.min(1, (x * (1 + x / 5.5)) / (1 + x * 0.62)); };
      const screen = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
      drawn.forEach((all, index) => {
        const image = context.createImageData(cell, cell);
        for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
          const sum = [0, 0, 0, 0];
          for (let j = 0; j < step; j++) for (let i = 0; i < step; i++) {
            const at = ((size - 1 - (y * step + j)) * size + x * step + i) * 4;
            for (let c = 0; c < 4; c++) sum[c]! += all[at + c]!;
          }
          const to = (y * cell + x) * 4;
          if (sum[3]! > 0) for (let c = 0; c < 3; c++) image.data[to + c] = 255 * screen(tone(sum[c]! / sum[3]!));
          image.data[to + 3] = Math.round((255 * sum[3]!) / (step * step * samples));
        }
        context.putImageData(image, index * cell, 0);
      });
      const blob = await new Promise<Blob>((done) => { canvas.toBlob((b) => done(b!), 'image/webp', quality); });
      return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(''));
    },
    clear: () => { drawn.length = 0; },
  });
}, { shader: readFileSync(here('creature.glsl'), 'utf8'), size: SIZE });

type Tools = { draw: (values: object, passes: number) => void; keepOnly: (index: number, from: number, box: number[]) => void; sheet: (cell: number, samples: number, quality: number) => Promise<string>; clear: () => void };
mkdirSync(folder, { recursive: true });
const began = Date.now();
for (const role of roles) {
  for (const pose of POSES) {
    const look = LOOKS[pose];
    const f = (type: string, ...value: number[]) => ({ type, value });
    await page.evaluate(({ values, passes }) => (window as unknown as Tools).draw(values, passes), { passes: PASSES, values: {
      uSize: f('2f', SIZE, SIZE), uSamples: f('1i', SAMPLES), uRole: f('1i', ROLES.indexOf(role)), uClay: f('3f', ...linear(COLORS[role])),
      uYaw: f('1f', look.yaw), uLean: f('1f', look.lean), uSquash: f('1f', look.squash), uNod: f('1f', look.nod),
      uLeftElbow: f('3f', ...look.left[0]), uLeftHand: f('3f', ...look.left[1]), uRightElbow: f('3f', ...look.right[0]), uRightHand: f('3f', ...look.right[1]),
      uEye: f('1i', ['open', 'closed', 'happy'].indexOf(look.eye)), uEyeSize: f('1f', look.eyeSize), uLid: f('4f', ...look.lid),
      uMouth: f('4f', ...look.mouth), uBrow: f('3f', ...look.brow),
    } });
  }
  await page.evaluate(([blink, rest]) => (window as unknown as Tools).keepOnly(blink!, rest!, [0.28, 0.39, 0.74, 0.67]), [POSES.indexOf('blink'), POSES.indexOf('rest')]);
  const sizes: string[] = [];
  for (const [name, cell, quality] of [[role, 256, 0.9], [`${role}-small`, 96, 0.92]] as const) {
    const bytes = Buffer.from(await page.evaluate(([c, s, q]) => (window as unknown as Tools).sheet(c!, s!, q!), [cell, PASSES * SAMPLES, quality]), 'base64');
    // The app may be showing the old one, so it is replaced in one step.
    writeFileSync(join(folder, `${name}.webp.new`), bytes);
    renameSync(join(folder, `${name}.webp.new`), join(folder, `${name}.webp`));
    sizes.push(`${name}.webp ${Math.round(bytes.length / 1024)} KB`);
  }
  await page.evaluate(() => (window as unknown as Tools).clear());
  console.log(`${sizes.join(', ')}  (${((Date.now() - began) / 1000).toFixed(0)} s)`);
}
await browser.close();
