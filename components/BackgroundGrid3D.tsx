"use client";

import { useEffect, useRef } from "react";

interface BackgroundGrid3DProps {
  /** Amber wireframe accents only while VM work is actually observed. */
  active: boolean;
}

interface NodePoint {
  baseX: number;
  baseY: number;
  phase: number;
  depth: number;
}

interface CubePoint {
  x: number;
  y: number;
  size: number;
  spin: number;
  depth: number;
  phase: number;
}

// Margin-only placement: the receipt and controls stay visually dominant.
const NODE_COUNT = 20;

function buildNodes(): NodePoint[] {
  const nodes: NodePoint[] = [];
  for (let i = 0; i < NODE_COUNT; i += 1) {
    const seq = ((i + 1) * 0.6180339887498949) % 1;
    const side = i % 2 === 0 ? 0 : 1;
    const edge = 0.035 + seq * 0.12;
    nodes.push({
      baseX: side === 0 ? edge : 1 - edge,
      baseY: 0.08 + (((i + 1) * 0.3819660112501051) % 1) * 0.84,
      phase: i * 0.7,
      depth: 0.5 + seq,
    });
  }
  return nodes;
}

const NODES = buildNodes();

// Ephemeral wireframe cubes representing disposable VMs, kept to the margins.
const CUBES: readonly CubePoint[] = [
  { x: 0.055, y: 0.2, size: 0.055, spin: 0.22, depth: 0.9, phase: 0.2 },
  { x: 0.945, y: 0.16, size: 0.05, spin: -0.17, depth: 1.1, phase: 1.7 },
  { x: 0.07, y: 0.64, size: 0.045, spin: 0.15, depth: 0.7, phase: 2.6 },
  { x: 0.93, y: 0.72, size: 0.06, spin: -0.2, depth: 1.2, phase: 3.9 },
  { x: 0.045, y: 0.9, size: 0.035, spin: 0.12, depth: 0.6, phase: 4.8 },
  { x: 0.955, y: 0.46, size: 0.038, spin: -0.14, depth: 0.8, phase: 5.5 },
];

const CUBE_EDGES: readonly [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const CUBE_CORNERS: readonly [number, number, number][] = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

function drawWireCube(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  spin: number,
  tilt: number,
  strokeStyle: string,
  lineWidth: number
) {
  const cosY = Math.cos(spin);
  const sinY = Math.sin(spin);
  const cosX = Math.cos(tilt);
  const sinX = Math.sin(tilt);
  const distance = 4.2;
  const projected: Array<[number, number]> = [];
  for (const [x, y, z] of CUBE_CORNERS) {
    // Rotate around Y then X.
    const x1 = x * cosY - z * sinY;
    const z1 = x * sinY + z * cosY;
    const y1 = y * cosX - z1 * sinX;
    const z2 = y * sinX + z1 * cosX;
    const scale = (distance / (distance + z2)) * radius;
    projected.push([cx + x1 * scale, cy + y1 * scale]);
  }
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = "round";
  for (const [from, to] of CUBE_EDGES) {
    const a = projected[from];
    const b = projected[to];
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
  // Small center node implies a disposable VM core.
  const center = projected[0];
  const opposite = projected[6];
  const centerX = (center[0] + opposite[0]) / 2;
  const centerY = (center[1] + opposite[1]) / 2;
  ctx.beginPath();
  ctx.fillStyle = strokeStyle;
  ctx.arc(centerX, centerY, Math.max(0.7, radius * 0.05), 0, Math.PI * 2);
  ctx.fill();
}

export function BackgroundGrid3D({ active }: BackgroundGrid3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = useRef(active);
  const redrawRef = useRef<((timeMs: number) => void) | null>(null);

  useEffect(() => {
    activeRef.current = active;
    if (redrawRef.current) redrawRef.current(performance.now());
  }, [active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointerQuery = window.matchMedia("(pointer: fine)");
    let reduced = reducedQuery.matches;
    let finePointer = finePointerQuery.matches;
    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let raf = 0;
    let hidden = typeof document !== "undefined" ? document.hidden : false;

    // Smoothed pointer parallax (desktop only, never on coarse/touch devices).
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };

    const drawFrame = (timeMs: number) => {
      if (!ctx || width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      const isActive = activeRef.current;
      const lineBase = isActive
        ? "rgba(251, 191, 36, 0.13)"
        : "rgba(255, 255, 255, 0.06)";
      const nodeBase = isActive
        ? "rgba(251, 191, 36, 0.46)"
        : "rgba(255, 255, 255, 0.18)";
      const cubeBase = isActive
        ? "rgba(251, 191, 36, 0.34)"
        : "rgba(255, 255, 255, 0.11)";
      const cubeAccent = isActive
        ? "rgba(251, 191, 36, 0.52)"
        : "rgba(255, 255, 255, 0.15)";

      const px = reduced ? 0 : pointer.x;
      const py = reduced ? 0 : pointer.y;

      // Muted perspective floor lines converging near the center.
      const horizon = height * 0.54 + py * height * 0.018;
      const vanishingX = width * 0.5 + px * width * 0.03;
      ctx.lineWidth = 1;
      ctx.strokeStyle = lineBase;

      const verticals = 15;
      for (let i = 0; i <= verticals; i += 1) {
        const t = i / verticals;
        const bottomX = width * (-0.38 + t * 1.76) + px * width * 0.012;
        ctx.beginPath();
        ctx.moveTo(vanishingX, horizon);
        ctx.lineTo(bottomX, height + 40);
        ctx.stroke();
      }

      const horizontals = 7;
      for (let i = 0; i <= horizontals; i += 1) {
        const ratio = i / horizontals;
        const eased = ratio * ratio;
        const y = horizon + eased * (height - horizon + 20);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Wireframe cubes at the margins: ephemeral VM silhouettes.
      const seconds = reduced ? 0 : timeMs / 1000;
      const cubeRadius = Math.max(12, Math.min(width, height) * 0.062);
      for (const cube of CUBES) {
        const floatX = reduced ? 0 : Math.sin(seconds * 0.25 + cube.phase) * 0.004;
        const floatY =
          reduced ? 0 : Math.cos(seconds * 0.2 + cube.phase) * 0.005;
        const cx =
          (cube.x + floatX) * width + px * cube.depth * 26;
        const cy =
          (cube.y + floatY) * height + py * cube.depth * 18;
        const spin = reduced ? cube.phase : cube.phase + seconds * cube.spin;
        const tilt = 0.55 + px * 0.08;
        const pulse = isActive
          ? 0.82 + 0.18 * Math.sin(seconds * 2.2 + cube.phase)
          : 1;
        const radius = cubeRadius * cube.size * 18 * pulse;
        drawWireCube(
          ctx,
          cx,
          cy,
          radius,
          spin,
          tilt,
          isActive ? cubeAccent : cubeBase,
          isActive ? 1.25 : 1
        );
      }

      // Faint margin nodes; only observed VM work adds amber.
      const drift = reduced ? 0 : timeMs * 0.00004;
      for (const node of NODES) {
        const offsetX = reduced ? 0 : Math.sin(drift + node.phase) * 0.004;
        const offsetY = reduced ? 0 : Math.cos(drift * 0.8 + node.phase) * 0.004;
        const x =
          (node.baseX + offsetX) * width + px * node.depth * 12;
        const y =
          (node.baseY + offsetY) * height + py * node.depth * 9;
        const radius = 1.1 + (node.phase % 1) * 0.9;
        ctx.beginPath();
        ctx.fillStyle = nodeBase;
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    redrawRef.current = drawFrame;

    const loop = (timeMs: number) => {
      if (!reduced && !hidden) {
        // Ease pointer parallax toward the latest target.
        pointer.x += (pointer.targetX - pointer.x) * 0.065;
        pointer.y += (pointer.targetY - pointer.y) * 0.065;
      }
      drawFrame(timeMs);
      if (!reduced && !hidden) {
        raf = window.requestAnimationFrame(loop);
      }
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawFrame(performance.now());
    };

    const startLoop = () => {
      if (reduced || hidden) return;
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(loop);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!finePointer || reduced) return;
      const nx = (event.clientX / Math.max(1, width)) * 2 - 1;
      const ny = (event.clientY / Math.max(1, height)) * 2 - 1;
      pointer.targetX = Math.max(-1, Math.min(1, nx));
      pointer.targetY = Math.max(-1, Math.min(1, ny));
    };

    const onPointerLeave = () => {
      pointer.targetX = 0;
      pointer.targetY = 0;
    };

    const onVisibility = () => {
      hidden = document.hidden;
      if (hidden) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      } else {
        drawFrame(performance.now());
        startLoop();
      }
    };

    const onReducedChange = () => {
      reduced = reducedQuery.matches;
      if (reduced) {
        window.cancelAnimationFrame(raf);
        raf = 0;
        pointer.x = 0;
        pointer.y = 0;
        pointer.targetX = 0;
        pointer.targetY = 0;
        drawFrame(0);
      } else {
        startLoop();
      }
    };

    const onPointerCapabilityChange = () => {
      finePointer = finePointerQuery.matches;
      if (!finePointer) {
        pointer.targetX = 0;
        pointer.targetY = 0;
      }
    };

    resize();
    startLoop();

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave);
    document.addEventListener("visibilitychange", onVisibility);
    if (typeof reducedQuery.addEventListener === "function") {
      reducedQuery.addEventListener("change", onReducedChange);
    } else {
      reducedQuery.addListener(onReducedChange);
    }
    if (typeof finePointerQuery.addEventListener === "function") {
      finePointerQuery.addEventListener("change", onPointerCapabilityChange);
    } else {
      finePointerQuery.addListener(onPointerCapabilityChange);
    }

    return () => {
      redrawRef.current = null;
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeave);
      document.removeEventListener("visibilitychange", onVisibility);
      if (typeof reducedQuery.removeEventListener === "function") {
        reducedQuery.removeEventListener("change", onReducedChange);
      } else {
        reducedQuery.removeListener(onReducedChange);
      }
      if (typeof finePointerQuery.removeEventListener === "function") {
        finePointerQuery.removeEventListener("change", onPointerCapabilityChange);
      } else {
        finePointerQuery.removeListener(onPointerCapabilityChange);
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full opacity-90"
    />
  );
}
