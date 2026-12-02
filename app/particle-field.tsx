"use client";

import { memo, useEffect, useRef } from "react";

/** Ambient, decorative dot field. Progress is reported separately by the caller. */
export default memo(function ParticleField({ active, compact = false }: { active: boolean; compact?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !active) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0, last = -Infinity, width = 0, height = 0, visible = !document.hidden;
    let color = "#a4bfa8";
    let spacing = 12;
    let points: { x: number; y: number; nx: number; ny: number; edge: number }[] = [];

    function resize() {
      const bounds = canvas!.getBoundingClientRect();
      width = bounds.width; height = bounds.height;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas!.width = Math.round(width * ratio);
      canvas!.height = Math.round(height * ratio);
      ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
      color = getComputedStyle(canvas!).color;
      const cols = compact ? 13 : Math.max(12, Math.min(64, Math.round(width / 13)));
      const rows = compact ? 5 : Math.max(8, Math.min(44, Math.round(height / 13)));
      spacing = Math.min(width / cols, height / rows);
      points = [];
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const nx = col / (cols - 1) * 2 - 1;
          const ny = row / (rows - 1) * 2 - 1;
          const edge = compact ? Math.max(.07, (1 - Math.pow(Math.abs(nx), 3.2)) * (1 - Math.pow(Math.abs(ny), 3.2))) : .72 + .28 * (1 - Math.abs(nx) * Math.abs(ny));
          points.push({ x: width * ((col + .5) / cols), y: height * ((row + .5) / rows), nx, ny, edge });
        }
      }
      draw(0);
    }

    function draw(seconds: number) {
      if (!width || !height) return;
      ctx!.clearRect(0, 0, width, height);
      ctx!.fillStyle = color;
      const aX = .42 * Math.sin(seconds * .56);
      const aY = .35 * Math.cos(seconds * .46);
      const bX = -.52 * Math.cos(seconds * .40);
      const bY = .33 * Math.sin(seconds * .53);

      for (const p of points) {
        const dx = p.nx - aX, dy = p.ny - aY;
        const ex = p.nx - bX, ey = p.ny - bY;
        const halo = Math.exp(-3.5 * (dx * dx + dy * dy)) + .68 * Math.exp(-4.6 * (ex * ex + ey * ey));
        const ripple = .5 + .5 * Math.sin(9 * Math.hypot(dx, dy) - seconds * 2.3 + p.nx * 1.5);
        const energy = Math.min(1, (compact ? .12 + .76 * halo : .28 + .67 * halo) * (.55 + .45 * ripple)) * p.edge;
        const radius = Math.max(.45, spacing * (.065 + .20 * energy));
        ctx!.globalAlpha = Math.min(.95, (compact ? .07 : .18) + .82 * energy);
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.globalAlpha = 1;
    }

    function tick(now: number) {
      frame = 0;
      if (!visible || motion.matches) return;
      if (now - last >= 33) { draw(now / 1000); last = now; }
      frame = window.requestAnimationFrame(tick);
    }

    function sync() {
      visible = !document.hidden;
      window.cancelAnimationFrame(frame);
      frame = 0;
      if (!visible) return;
      if (motion.matches) draw(0);
      else frame = window.requestAnimationFrame(tick);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const theme = new MutationObserver(resize);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    resize(); sync();
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect(); theme.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [active, compact]);

  return <canvas ref={ref} className={compact ? "particleField particleFieldCompact" : "particleField"} aria-hidden="true" />;
});
