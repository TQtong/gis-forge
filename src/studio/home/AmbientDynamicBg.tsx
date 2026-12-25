/**
 * @file 全页动态氛围背景组件（AmbientDynamicBg）。
 * 彻底替代单调的静态正交网格背景，基于纯 GPU 合成变换（transform / opacity）与流光 SVG 路径
 * 构建持续流动的深空极光星云、地形能量等高线光波、漂浮微光粒子与鼠标追踪光晕。
 * 支持深浅双主题自动适配并完整遵循 prefers-reduced-motion。
 */

import { useEffect, useRef, type ReactElement } from 'react';

/** 漂浮星光粒子描述。 */
interface AmbientStar {
  /** 水平位置百分比（0–100）。 */
  readonly left: number;
  /** 垂直位置百分比（0–100）。 */
  readonly top: number;
  /** 粒子像素直径。 */
  readonly size: number;
  /** 漂浮动画周期（秒）。 */
  readonly duration: number;
  /** 动画初始延迟（秒）。 */
  readonly delay: number;
  /** 色相倾向（主色 / 辅色 / 暖光）。 */
  readonly tone: 'accent' | 'indigo' | 'amber';
}

/** 预计算 34 颗均匀铺满全宽的漂浮微光粒子，避免渲染期随机抖动与额外分配。 */
const AMBIENT_STARS: readonly AmbientStar[] = Array.from({ length: 34 }, (_, idx) => {
  const h1 = Math.abs(Math.sin(idx * 12.9898 + 1.37) * 43758.5453) % 1;
  const h2 = Math.abs(Math.sin(idx * 78.233 + 4.19) * 24634.6345) % 1;
  const h3 = Math.abs(Math.sin(idx * 39.425 + 9.11) * 19283.4712) % 1;
  const tones: readonly AmbientStar['tone'][] = ['accent', 'indigo', 'accent', 'amber'];
  return {
    left: Number((2 + h1 * 96).toFixed(2)),
    top: Number((3 + h2 * 94).toFixed(2)),
    size: Number((1.8 + h3 * 2.6).toFixed(1)),
    duration: Number((7.5 + (idx % 6) * 1.9).toFixed(1)),
    delay: Number((-(idx * 0.65)).toFixed(2)),
    tone: tones[idx % tones.length]!,
  };
});

/**
 * 渲染固定于滚动容器底层的全屏动态流光背景（极光球 + 地形流光波带 + 漂浮星尘 + 跟随光晕）。
 *
 * @returns pointer-events-none 动态视觉底层容器
 * @example <AmbientDynamicBg />
 * @stability internal
 */
export function AmbientDynamicBg(): ReactElement {
  const layerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduced) return;

    let rafId = 0;
    let targetX = 50;
    let targetY = 38;
    let curX = 50;
    let curY = 38;

    const handleMove = (ev: PointerEvent): void => {
      targetX = (ev.clientX / Math.max(1, window.innerWidth)) * 100;
      targetY = (ev.clientY / Math.max(1, window.innerHeight)) * 100;
    };

    const tick = (): void => {
      curX += (targetX - curX) * 0.06;
      curY += (targetY - curY) * 0.06;
      el.style.setProperty('--ambient-mx', `${curX.toFixed(2)}%`);
      el.style.setProperty('--ambient-my', `${curY.toFixed(2)}%`);
      rafId = requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', handleMove, { passive: true });
    rafId = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('pointermove', handleMove);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className="ambient-dynamic-layer pointer-events-none fixed inset-x-0 top-[56px] bottom-0 z-0 overflow-hidden"
    >
      {/* 1. 三组大尺度有机漂移极光星云球 */}
      <div className="ambient-orb ambient-orb-1" />
      <div className="ambient-orb ambient-orb-2" />
      <div className="ambient-orb ambient-orb-3" />

      {/* 2. 鼠标跟随柔和光子雾晕 */}
      <div className="ambient-cursor-aura" />

      {/* 3. 全宽流动地形等高线光波与轨道信号流（替代死板静态方格） */}
      <svg
        viewBox="0 0 1920 1080"
        preserveAspectRatio="none"
        className="ambient-wave-svg absolute inset-0 h-full w-full"
        fill="none"
      >
        <defs>
          <linearGradient id="ambient-ribbon-a" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0" />
            <stop offset="30%" stopColor="var(--accent)" stopOpacity="0.45" />
            <stop offset="65%" stopColor="var(--accent-2)" stopOpacity="0.4" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="ambient-ribbon-b" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--accent-2)" stopOpacity="0" />
            <stop offset="40%" stopColor="var(--accent-2)" stopOpacity="0.38" />
            <stop offset="75%" stopColor="var(--amber)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--accent-2)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* 缓慢漂移的流畅地形波带 */}
        <g className="ambient-wave-group-a">
          <path
            d="M-120 260 C 260 150, 560 360, 960 250 C 1360 140, 1620 340, 2040 220"
            stroke="url(#ambient-ribbon-a)"
            strokeWidth="1.5"
          />
          <path
            d="M-120 305 C 290 195, 590 400, 980 295 C 1380 185, 1650 385, 2040 265"
            stroke="url(#ambient-ribbon-a)"
            strokeWidth="1"
            strokeOpacity="0.65"
          />
          <path
            d="M-120 260 C 260 150, 560 360, 960 250 C 1360 140, 1620 340, 2040 220"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="ambient-beam-fast"
          />
        </g>

        <g className="ambient-wave-group-b">
          <path
            d="M-120 680 C 320 560, 660 790, 1080 650 C 1440 530, 1700 740, 2040 620"
            stroke="url(#ambient-ribbon-b)"
            strokeWidth="1.4"
          />
          <path
            d="M-120 735 C 340 620, 690 845, 1110 705 C 1470 590, 1730 795, 2040 675"
            stroke="url(#ambient-ribbon-b)"
            strokeWidth="0.95"
            strokeOpacity="0.55"
          />
          <path
            d="M-120 680 C 320 560, 660 790, 1080 650 C 1440 530, 1700 740, 2040 620"
            stroke="var(--accent-2)"
            strokeWidth="2"
            strokeLinecap="round"
            className="ambient-beam-slow"
          />
        </g>

        <g className="ambient-wave-group-c">
          <path
            d="M-120 940 C 240 850, 620 1010, 1020 905 C 1410 805, 1710 960, 2040 875"
            stroke="url(#ambient-ribbon-a)"
            strokeWidth="1.2"
            strokeOpacity="0.65"
          />
          <path
            d="M-120 940 C 240 850, 620 1010, 1020 905 C 1410 805, 1710 960, 2040 875"
            stroke="var(--amber)"
            strokeWidth="1.8"
            strokeLinecap="round"
            className="ambient-beam-mid"
          />
        </g>
      </svg>

      {/* 4. 34 颗全宽分布的柔和漂浮星光微粒 */}
      {AMBIENT_STARS.map((star, index) => (
        <span
          key={index}
          className={`ambient-star ambient-star-${star.tone}`}
          style={{
            left: `${star.left}%`,
            top: `${star.top}%`,
            width: `${star.size}px`,
            height: `${star.size}px`,
            animationDuration: `${star.duration}s`,
            animationDelay: `${star.delay}s`,
          }}
        />
      ))}
    </div>
  );
}
