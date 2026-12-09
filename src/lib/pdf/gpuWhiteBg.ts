import { IS_MAC } from '../platform';

/**
 * macOS 专属 WebGL2 Fragment Shader 零显存回读去白底加速器：
 * - 利用惰性单例离屏 WebGL2 画布直接将裁剪后的 Canvas / ImageBitmap / HTMLImageElement 上传为 GPU 纹理；
 * - Fragment Shader 在 [0..255] 整数标度上 100% 像素级复刻 `applyWhiteBgRemoval` 的色彩与柔和边缘算法；
 * - 严格保持 `premultipliedAlpha: false` 与 `UNPACK_PREMULTIPLY_ALPHA_WEBGL = false`，杜绝文字与红章边缘发黑发灰；
 * - 渲染完毕后直接 GPU→GPU `drawImage` 写回目标 2D Canvas，彻底省去 `getImageData` → CPU 遍历百万像素 → `putImageData` 的同步回读阻塞；
 * - 每次调用后立即销毁临时纹理并将离屏帧缓冲收缩至有界小尺寸，遇到 `webglcontextlost` 或非 macOS / 无 WebGL2 环境时 100% 无损回退 CPU 路径。
 */

/** 单次 GPU 处理允许的最大单边像素尺寸（超出时安全回退 CPU，防止瞬时分配超大帧缓冲） */
const MAX_GPU_PROCESS_DIM = 4096;

/** 空闲态离屏 WebGL 画布允许保留的最大单边尺寸（超过后立即收缩为 64×64 释放显存） */
const MAX_IDLE_CANVAS_DIM = 256;
const IDLE_SHRINK_DIM = 64;

const VERTEX_SHADER_SOURCE = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;

void main() {
  // WebGL 纹理默认顶行在 v=0.0、底行在 v=1.0；NDC y=+1 为顶、y=-1 为底
  // 在顶点着色器内直接翻转 V 轴，无需开启 UNPACK_FLIP_Y_WEBGL，保持 ImageBitmap 零翻转直传
  v_uv = vec2((a_pos.x + 1.0) * 0.5, (1.0 - a_pos.y) * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform float u_threshold;

in vec2 v_uv;
out vec4 outColor;

void main() {
  vec4 texel = texture(u_tex, v_uv);
  // floor(x + 0.5) 与 JS Math.round(x) 在 [0..255] 非负区间 100% 一致（避免 GLSL round 银行家偶舍入差异）
  float a = floor(texel.a * 255.0 + 0.5);
  if (a <= 0.0) {
    outColor = vec4(texel.rgb, 0.0);
    return;
  }

  float r = floor(texel.r * 255.0 + 0.5);
  float g = floor(texel.g * 255.0 + 0.5);
  float b = floor(texel.b * 255.0 + 0.5);

  float softEdge = max(0.0, u_threshold - 28.0);
  float minC = min(r, min(g, b));
  float maxC = max(r, max(g, b));
  float chroma = maxC - minC;

  float outA = a;
  if (minC >= u_threshold && chroma <= 26.0) {
    outA = 0.0;
  } else if (minC >= softEdge && chroma <= 22.0) {
    float denom = max(1.0, u_threshold - softEdge);
    float ratio = clamp((u_threshold - minC) / denom, 0.0, 1.0);
    outA = floor(a * ratio + 0.5);
  }

  outColor = vec4(texel.rgb, outA / 255.0);
}
`;

interface GpuWhiteBgSingleton {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  uTexLoc: WebGLUniformLocation;
  uThresholdLoc: WebGLUniformLocation;
  maxTextureSize: number;
}

let singleton: GpuWhiteBgSingleton | null = null;
let sharedCanvas: HTMLCanvasElement | null = null;
let contextLost = false;
let permanentlyUnsupported = false;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function disposeSingletonResources(ctx: GpuWhiteBgSingleton): void {
  const { gl, program, vao, vbo, canvas } = ctx;
  try {
    if (!gl.isContextLost()) {
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
    }
  } catch {
    // 忽略上下文销毁期清理异常
  }
  canvas.width = 1;
  canvas.height = 1;
}

function ensureSharedCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (sharedCanvas) return sharedCanvas;

  const canvas = document.createElement('canvas');
  canvas.width = IDLE_SHRINK_DIM;
  canvas.height = IDLE_SHRINK_DIM;

  canvas.addEventListener(
    'webglcontextlost',
    (e) => {
      e.preventDefault();
      contextLost = true;
      singleton = null;
    },
    false,
  );

  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      contextLost = false;
      singleton = null;
    },
    false,
  );

  sharedCanvas = canvas;
  return canvas;
}

function ensureGpuWhiteBgSingleton(): GpuWhiteBgSingleton | null {
  if (!IS_MAC || permanentlyUnsupported || contextLost) return null;
  if (typeof document === 'undefined' || typeof WebGL2RenderingContext === 'undefined') {
    permanentlyUnsupported = true;
    return null;
  }

  if (singleton) {
    if (!singleton.gl.isContextLost()) {
      return singleton;
    }
    contextLost = true;
    singleton = null;
    return null;
  }

  const canvas = ensureSharedCanvas();
  if (!canvas) return null;

  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
  } catch {
    gl = null;
  }

  if (!gl) {
    permanentlyUnsupported = true;
    return null;
  }

  if (gl.isContextLost()) {
    contextLost = true;
    return null;
  }

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    permanentlyUnsupported = true;
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    permanentlyUnsupported = true;
    return null;
  }

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  // 链接完成后即可释放独立 Shader 句柄
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    permanentlyUnsupported = true;
    return null;
  }

  const uTexLoc = gl.getUniformLocation(program, 'u_tex');
  const uThresholdLoc = gl.getUniformLocation(program, 'u_threshold');
  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();

  if (!uTexLoc || !uThresholdLoc || !vao || !vbo) {
    if (vbo) gl.deleteBuffer(vbo);
    if (vao) gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
    permanentlyUnsupported = true;
    return null;
  }

  // 单全屏三角形覆盖 [-1, 1]^2，仅 24 字节静态顶点，零对角线接缝
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  // 严格关闭混合、抖动与深度裁剪，确保直通 RGBA 精确覆盖输出
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.DITHER);

  const rawMaxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;

  singleton = {
    canvas,
    gl,
    program,
    vao,
    vbo,
    uTexLoc,
    uThresholdLoc,
    maxTextureSize: Math.max(1024, rawMaxTex),
  };

  return singleton;
}

/**
 * 判断当前运行环境是否可用 macOS WebGL2 去白底快速通道。
 */
export function canUseMacWebGL2WhiteBg(): boolean {
  return ensureGpuWhiteBgSingleton() !== null;
}

/**
 * 使用 WebGL2 Fragment Shader 将源图像（Canvas / ImageBitmap / HTMLImageElement）去白底后直接绘入目标 2D Canvas。
 * - 支持 `source === targetCanvas` 原地去白底（仅在 GPU 渲染完全成功且 `gl.getError() === NO_ERROR` 后才清空并覆写 `targetCanvas`，失败时原画布像素 100% 完好无损）；
 * - 返回 `true` 代表 GPU 已完成去白底写入；返回 `false` 代表未启用或遇到异常，调用方应无缝回退至 CPU `applyWhiteBgRemoval`。
 */
export function tryRemoveWhiteBgWithGpuToCanvas(
  source: TexImageSource,
  targetCanvas: HTMLCanvasElement,
  targetCtx: CanvasRenderingContext2D,
  threshold: number,
): boolean {
  if (!IS_MAC) return false;

  const width = targetCanvas.width;
  const height = targetCanvas.height;
  if (width <= 0 || height <= 0) return false;

  const ctx = ensureGpuWhiteBgSingleton();
  if (!ctx) return false;

  const maxDim = Math.min(ctx.maxTextureSize, MAX_GPU_PROCESS_DIM);
  if (width > maxDim || height > maxDim) {
    return false;
  }

  const { gl, canvas: glCanvas } = ctx;
  if (gl.isContextLost()) {
    contextLost = true;
    singleton = null;
    return false;
  }

  const texture = gl.createTexture();
  if (!texture) return false;

  try {
    if (glCanvas.width !== width) glCanvas.width = width;
    if (glCanvas.height !== height) glCanvas.height = height;

    // 有界排空前序残留错误码（防止 CONTEXT_LOST 时无限循环）
    for (let i = 0; i < 8; i++) {
      if (gl.getError() === gl.NO_ERROR) break;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // 严禁预乘 Alpha，确保浅灰/红章半透明抗锯齿边缘色彩不发黑发灰
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(ctx.program);
    gl.uniform1i(ctx.uTexLoc, 0);
    gl.uniform1f(ctx.uThresholdLoc, threshold);

    gl.bindVertexArray(ctx.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) {
      if (gl.isContextLost()) {
        contextLost = true;
        singleton = null;
      }
      return false;
    }

    // 确认 GPU 帧缓冲无误后原子覆写目标 2D 画布（同步调用栈内直接 GPU→GPU 拷贝）
    targetCtx.clearRect(0, 0, width, height);
    targetCtx.drawImage(glCanvas, 0, 0, width, height, 0, 0, width, height);
    return true;
  } catch {
    if (singleton && singleton.gl.isContextLost()) {
      contextLost = true;
      disposeSingletonResources(singleton);
      singleton = null;
    }
    return false;
  } finally {
    try {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteTexture(texture);
    } catch {
      // 忽略上下文丢失时的纹理解绑异常
    }
    // 将常驻离屏画布尺寸控制在有界范围（<= 256×256），大图处理完毕立即收缩回 64×64（16KB）
    if (glCanvas.width > MAX_IDLE_CANVAS_DIM || glCanvas.height > MAX_IDLE_CANVAS_DIM) {
      glCanvas.width = IDLE_SHRINK_DIM;
      glCanvas.height = IDLE_SHRINK_DIM;
    }
  }
}
