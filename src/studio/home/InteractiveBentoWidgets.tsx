/**
 * @file 首页炫酷微交互实验室、3D 视差入口卡片、L0–L6 立体爆炸架构栈与零依赖代码高亮组件。
 * 全部基于硬件加速 CSS Transform / SVG 光束动画与受控 React 状态构建，
 * 严格遵守 `prefers-reduced-motion` 与无障碍规范，不替代任何第二屏 WebGPU 地图渲染。
 */

import {
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { ArrowUpRight, Check, Cpu, Layers, ShieldCheck, Sparkles } from 'lucide-react';
import type { StudioLocale, StudioSceneId, StudioViewMode } from '../types.ts';

/** 鼠标追踪光子聚光灯卡片属性。 */
export interface SpotlightCardProps {
  /** 附加样式类。 */
  readonly className?: string;
  /** 子节点内容。 */
  readonly children: ReactNode;
}

/**
 * 跟随鼠标坐标实时投射光子径向高光的玻璃态卡片容器。
 *
 * @param props - 容器样式与子元素
 * @returns 光子聚光灯卡片
 * @example <SpotlightCard className="p-6">...</SpotlightCard>
 * @stability internal
 */
export function SpotlightCard({ className = '', children }: SpotlightCardProps): ReactElement {
  const cardRef = useRef<HTMLDivElement | null>(null);

  const handlePointerMove = (ev: PointerEvent<HTMLDivElement>): void => {
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${ev.clientX - rect.left}px`);
    el.style.setProperty('--my', `${ev.clientY - rect.top}px`);
  };

  return (
    <div
      ref={cardRef}
      onPointerMove={handlePointerMove}
      className={`spotlight-card rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)]/85 backdrop-blur-md ${className}`}
    >
      {children}
    </div>
  );
}

/** 3D 透视倾斜场景入口卡片属性。 */
export interface TiltPortalCardProps {
  /** 链接地址（支持原生新开标签）。 */
  readonly href: string;
  /** 点击回调。 */
  readonly onClick: (ev: MouseEvent<HTMLAnchorElement>) => void;
  /** 场景 ID。 */
  readonly sceneId: StudioSceneId;
  /** 标题。 */
  readonly title: string;
  /** 描述。 */
  readonly description: string;
  /** 引擎标签。 */
  readonly engineLabel: string;
  /** 技术特性标签。 */
  readonly tag: string;
  /** 进入按钮文案。 */
  readonly actionLabel: string;
}

/**
 * 根据场景绘制带动态流光的装饰性全息线描背景图形（仅用于卡片视觉点缀）。
 *
 * @param props - 场景标识
 * @returns 装饰性 SVG 图形
 */
function SceneHologramArtwork({ sceneId }: { readonly sceneId: StudioSceneId }): ReactElement {
  if (sceneId === 'service-terrain-switch') {
    return (
      <svg viewBox="0 0 320 120" className="h-28 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="sts-relief" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {/* 左侧堆叠多源地图瓦片平面（XYZ / ArcGIS REST / TMS） */}
        <polygon
          points="24,86 78,68 124,82 70,100"
          fill="currentColor"
          fillOpacity="0.08"
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeWidth="1.2"
        />
        <polygon
          points="24,68 78,50 124,64 70,82"
          fill="#6366f1"
          fillOpacity="0.14"
          stroke="#818cf8"
          strokeOpacity="0.72"
          strokeWidth="1.3"
        />
        <polygon
          points="24,50 78,32 124,46 70,64"
          fill="currentColor"
          fillOpacity="0.18"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <line x1="51" y1="41" x2="97" y2="55" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" />
        <line x1="47" y1="57" x2="101" y2="39" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" />
        {/* 数据流向连接线 */}
        <path
          d="M126 56 C146 56, 146 56, 166 56"
          stroke="#f59e0b"
          strokeWidth="1.6"
          strokeDasharray="4 3"
          className="animate-signal-dash"
        />
        <circle cx="146" cy="56" r="3" fill="#f59e0b" />
        {/* 右侧三维地形起伏剖面与等高线网格 */}
        <path
          d="M168 102 L192 78 L218 46 L242 62 L268 22 L292 52 L314 38 L314 106 L168 106 Z"
          fill="url(#sts-relief)"
        />
        <path
          d="M168 102 L192 78 L218 46 L242 62 L268 22 L292 52 L314 38"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path
          d="M168 106 L196 86 L222 60 L246 74 L270 42 L294 66 L314 54"
          stroke="#818cf8"
          strokeOpacity="0.65"
          strokeWidth="1.15"
        />
        <circle cx="268" cy="22" r="3.5" fill="currentColor" />
        <circle cx="268" cy="22" r="9" stroke="currentColor" strokeOpacity="0.45" className="animate-glow-breathe" />
        <line x1="268" y1="26" x2="268" y2="104" stroke="currentColor" strokeDasharray="3 3" strokeOpacity="0.45" />
      </svg>
    );
  }
  if (sceneId === 'huashan') {
    return (
      <svg viewBox="0 0 320 120" className="h-28 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="hs-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          d="M0 108 L46 84 L96 42 L144 62 L198 18 L254 54 L320 34 L320 120 L0 120 Z"
          fill="url(#hs-fill)"
        />
        <path
          d="M0 108 L46 84 L96 42 L144 62 L198 18 L254 54 L320 34"
          stroke="currentColor"
          strokeWidth="1.8"
        />
        <path
          d="M0 114 L52 94 L104 60 L150 76 L202 38 L258 68 L320 52"
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeWidth="1.1"
          className="animate-signal-dash"
        />
        <circle cx="198" cy="18" r="4" fill="currentColor" />
        <circle cx="198" cy="18" r="10" stroke="currentColor" strokeOpacity="0.45" className="animate-glow-breathe" />
        <line x1="198" y1="22" x2="198" y2="108" stroke="currentColor" strokeDasharray="3 3" strokeOpacity="0.5" />
      </svg>
    );
  }
  if (sceneId === 'harbor') {
    return (
      <svg viewBox="0 0 320 120" className="h-28 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
        <path d="M12 102 L308 102" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.2" />
        <rect x="34" y="64" width="22" height="38" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeOpacity="0.55" />
        <rect x="64" y="42" width="24" height="60" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeOpacity="0.72" />
        <rect x="96" y="18" width="28" height="84" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.6" />
        <rect x="132" y="50" width="22" height="52" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeOpacity="0.6" />
        <path d="M174 102 L222 26 L270 102" stroke="currentColor" strokeWidth="1.7" />
        <path
          d="M222 26 L192 102 M222 26 L210 102 M222 26 L236 102 M222 26 L254 102 M222 26 L292 102"
          stroke="currentColor"
          strokeOpacity="0.45"
          strokeWidth="1"
        />
        <path d="M18 90 Q160 72 302 90" stroke="#818cf8" strokeWidth="1.4" className="animate-signal-dash" />
      </svg>
    );
  }
  if (sceneId === 'globe') {
    return (
      <svg viewBox="0 0 320 120" className="h-28 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
        <circle cx="160" cy="60" r="42" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="160" cy="60" r="50" stroke="currentColor" strokeOpacity="0.35" strokeDasharray="4 5" className="animate-slow-ring" />
        <ellipse cx="160" cy="60" rx="18" ry="42" stroke="currentColor" strokeOpacity="0.55" />
        <ellipse cx="160" cy="60" rx="42" ry="15" stroke="currentColor" strokeOpacity="0.45" />
        <path d="M124 44 Q160 2 198 42" stroke="#f59e0b" strokeWidth="1.6" className="animate-signal-dash" />
        <circle cx="198" cy="42" r="3" fill="#f59e0b" />
        <circle cx="124" cy="44" r="3" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 320 120" className="h-28 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
      <polygon points="62,24 134,14 166,58 118,98 46,76" fill="currentColor" fillOpacity="0.07" stroke="currentColor" strokeOpacity="0.45" />
      <polygon points="134,14 234,20 264,72 166,58" fill="#6366f1" fillOpacity="0.12" stroke="#818cf8" strokeOpacity="0.65" />
      <polygon points="166,58 264,72 214,106 118,98" fill="currentColor" fillOpacity="0.06" stroke="currentColor" strokeOpacity="0.4" />
      <circle cx="166" cy="58" r="18" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="166" cy="58" r="34" stroke="currentColor" strokeOpacity="0.55" className="animate-signal-dash" />
      <circle cx="166" cy="58" r="3.5" fill="#f59e0b" />
    </svg>
  );
}

/**
 * 鼠标驱动 3D 透视倾斜与流光渐变的第二屏场景传送门卡片。
 *
 * @param props - 场景元数据与导航事件
 * @returns 可交互 3D 视差卡片
 * @example <TiltPortalCard sceneId="default" ... />
 * @stability internal
 */
export function TiltPortalCard(props: TiltPortalCardProps): ReactElement {
  const linkRef = useRef<HTMLAnchorElement | null>(null);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });

  const handleMove = (ev: PointerEvent<HTMLAnchorElement>): void => {
    const el = linkRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (ev.clientX - rect.left) / Math.max(1, rect.width);
    const py = (ev.clientY - rect.top) / Math.max(1, rect.height);
    el.style.setProperty('--mx', `${ev.clientX - rect.left}px`);
    el.style.setProperty('--my', `${ev.clientY - rect.top}px`);
    setTilt({ rx: (0.5 - py) * 7, ry: (px - 0.5) * 9 });
  };

  const handleLeave = (): void => {
    setTilt({ rx: 0, ry: 0 });
  };

  return (
    <a
      ref={linkRef}
      href={props.href}
      onClick={props.onClick}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      style={{
        transform: `perspective(950px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
      }}
      className="spotlight-card group flex flex-col justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)]/90 p-5 backdrop-blur-md transition-[transform,border-color,box-shadow] duration-200 will-change-transform"
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <span
            translate="no"
            className="rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent)]"
          >
            {props.engineLabel}
          </span>
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)]">
            <span>{props.actionLabel}</span>
            <ArrowUpRight
              aria-hidden="true"
              className="size-3.5 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
            />
          </span>
        </div>

        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-code)] px-3 py-2">
          <SceneHologramArtwork sceneId={props.sceneId} />
        </div>

        <div>
          <h3 className="font-display text-lg font-semibold text-[var(--text-primary)]">
            {props.title}
          </h3>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
            {props.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-[var(--border)] pt-3 font-mono text-[11px] text-[var(--text-muted)]">
        <span className="truncate">{props.tag}</span>
        <span aria-hidden="true" className="text-[var(--accent)]">WebGPU</span>
      </div>
    </a>
  );
}

/**
 * 微交互模拟器 1：2D / 2.5D / 3D 单画布投影变形立体演示器。
 *
 * @param props - 当前界面语言
 * @returns 可点击变形的 3D 投影栈卡片
 * @example <ProjectionMorphWidget locale="zh" />
 * @stability internal
 */
export function ProjectionMorphWidget({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  const [mode, setMode] = useState<StudioViewMode>('25d');

  const stageTransform =
    mode === '2d'
      ? 'perspective(900px) rotateX(0deg) rotateZ(0deg) scale(0.95)'
      : mode === '25d'
        ? 'perspective(900px) rotateX(56deg) rotateZ(-28deg) scale(0.92)'
        : 'perspective(900px) rotateX(34deg) rotateZ(12deg) scale(0.94)';

  const meta =
    mode === '2d'
      ? { proj: 'Ortho Matrix', pitch: '0.0°', layers: '0 Rebuilds', radius: '12px' }
      : mode === '25d'
        ? { proj: 'Perspective Reversed-Z', pitch: '52.0°', layers: '0 Rebuilds', radius: '16px' }
        : { proj: 'WGS84 Ellipsoid ECEF', pitch: '44.5°', layers: '0 Rebuilds', radius: '9999px' };

  return (
    <SpotlightCard className="flex flex-col justify-between p-6 lg:col-span-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-md">
          <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
            <Sparkles aria-hidden="true" className="size-3.5" />
            <span translate="no">ViewMorph · Single Surface</span>
          </div>
          <h3 className="mt-1.5 font-display text-xl font-semibold text-[var(--text-primary)]">
            {isEn ? 'Continuous 2D / 2.5D / 3D Projection Morph' : '单画布 2D / 2.5D / 3D 无缝投影变形'}
          </h3>
          <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
            {isEn
              ? 'Click a mode below to preview how GIS-Forge morphs one shared GPU layer stack without destroying buffers or tile caches.'
              : '点击下方维度按钮，实时观察同一套图层栈与瓦片缓存如何在正交平面、倾斜透视与真三维椭球间零重建变形。'}
          </p>
        </div>

        <div
          role="group"
          aria-label={isEn ? 'Preview projection morph' : '切换投影变形演示'}
          className="inline-flex rounded-full border border-[var(--border)] bg-[var(--bg-elevated)] p-1"
        >
          {(
            [
              { id: '2d', label: '2D Ortho' },
              { id: '25d', label: '2.5D Tilt' },
              { id: '3d', label: '3D WGS84' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={mode === item.id}
              onClick={() => setMode(item.id)}
              className={`rounded-full px-3 py-1 font-mono text-[11.5px] font-semibold transition-colors ${
                mode === item.id
                  ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* 立体 3D 变形图层栈舞台 */}
      <div className="relative my-5 flex h-52 items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-code)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(0,229,255,0.16),transparent_64%)]"
        />

        <div
          style={{ transform: stageTransform, transformStyle: 'preserve-3d' }}
          className="relative h-36 w-52 transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]"
        >
          {/* 底层：栅格影像 / 椭球基面 */}
          <div
            style={{
              borderRadius: meta.radius,
              transform: mode === '2d' ? 'translateZ(0px)' : 'translateZ(-22px)',
            }}
            className="absolute inset-0 border border-[var(--accent)]/45 bg-[linear-gradient(135deg,rgba(0,229,255,0.14),rgba(99,102,241,0.18))] transition-[border-radius,transform] duration-700"
          >
            <div className="h-full w-full opacity-45 [background-image:linear-gradient(to_right,rgba(0,229,255,0.35)_1px,transparent_1px),linear-gradient(to_bottom,rgba(0,229,255,0.35)_1px,transparent_1px)] [background-size:22px_22px]" />
          </div>

          {/* 中层：矢量要素 / 地形等高 */}
          <div
            style={{
              borderRadius: meta.radius,
              transform: mode === '2d' ? 'translateZ(2px)' : mode === '25d' ? 'translateZ(18px)' : 'translateZ(14px) scale(0.9)',
            }}
            className="absolute inset-3 border border-indigo-400/55 bg-indigo-500/12 backdrop-blur-[1px] transition-[border-radius,transform] duration-700"
          />

          {/* 顶层：3D 拉伸体块 / 轨道光环 */}
          <div
            style={{
              borderRadius: meta.radius,
              transform: mode === '2d' ? 'translateZ(4px)' : mode === '25d' ? 'translateZ(42px)' : 'translateZ(30px) scale(0.76)',
            }}
            className="absolute inset-7 flex items-center justify-center border border-[#00e5ff]/85 bg-[#00e5ff]/12 shadow-[0_0_24px_-4px_rgba(0,229,255,0.55)] transition-[border-radius,transform] duration-700"
          >
            <span translate="no" className="font-mono text-[11px] font-bold tracking-wider text-cyan-200">
              {mode === '2d' ? 'ORTHO 2D' : mode === '25d' ? 'EXTRUSION 2.5D' : 'ELLIPSOID 3D'}
            </span>
          </div>
        </div>
      </div>

      {/* 实时同步着色器参数读数 */}
      <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2">
          <div className="text-[10px] text-[var(--text-muted)]">Projection</div>
          <div translate="no" className="truncate font-semibold text-[var(--text-primary)]">{meta.proj}</div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2">
          <div className="text-[10px] text-[var(--text-muted)]">Camera Pitch</div>
          <div className="font-semibold text-[var(--accent)]">{meta.pitch}</div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] px-3 py-2">
          <div className="text-[10px] text-[var(--text-muted)]">GPU Cache</div>
          <div translate="no" className="font-semibold text-[var(--success)]">{meta.layers}</div>
        </div>
      </div>
    </SpotlightCard>
  );
}

/**
 * 微交互模拟器 2：有限远平面 Reversed-Z 与传统 24-bit 深度精度实时对比器。
 *
 * @param props - 当前界面语言
 * @returns 可拖动高度滑块的精度对比卡片
 * @example <ReversedZComparatorWidget locale="zh" />
 * @stability internal
 */
export function ReversedZComparatorWidget({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  // 指数刻度：0 -> 10m, 100 -> 20,000km
  const [altSlider, setAltSlider] = useState(68);
  const altitudeM = Math.round(10 * Math.pow(2_000_000, altSlider / 100));
  const altLabel =
    altitudeM >= 1_000_000
      ? `${(altitudeM / 1000).toFixed(0)}\u00A0km`
      : altitudeM >= 1000
        ? `${(altitudeM / 1000).toFixed(1)}\u00A0km`
        : `${altitudeM}\u00A0m`;

  // 传统正序深度在远距离急剧恶化；有限 Reversed-Z 始终维持高精度稳定
  const legacyHealth = Math.max(8, Math.round(100 - Math.pow(altSlider / 100, 1.5) * 92));
  const reversedHealth = Math.max(94, Math.round(100 - (altSlider / 100) * 5));
  const zFightingRisk = legacyHealth < 45;

  return (
    <SpotlightCard className="flex flex-col justify-between p-6 lg:col-span-5">
      <div>
        <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--accent)]">
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          <span translate="no">Mandatory Finite Reversed-Z</span>
        </div>
        <h3 className="mt-1.5 font-display text-xl font-semibold text-[var(--text-primary)]">
          {isEn ? 'Zero Z-Fighting From Street to Orbit' : '街道到太空零深度闪烁'}
        </h3>
        <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
          {isEn
            ? 'Drag camera altitude to compare standard depth precision collapse vs GIS-Forge finite Reversed-Z.'
            : '拖动相机海拔滑块，直观对比传统深度缓冲远距崩溃与有限 Reversed-Z 全尺度稳定精度。'}
        </p>
      </div>

      <div className="my-5 space-y-4">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] p-3.5">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="home-rz-alt" className="font-medium text-[var(--text-primary)]">
              {isEn ? 'Simulated Camera Altitude' : '模拟相机海拔高度'}
            </label>
            <span className="font-mono font-semibold text-[var(--accent)] tabular-nums">{altLabel}</span>
          </div>
          <input
            id="home-rz-alt"
            type="range"
            min={0}
            max={100}
            value={altSlider}
            onChange={(ev) => setAltSlider(Number(ev.target.value))}
            className="mt-2.5 w-full accent-[var(--accent)]"
          />
        </div>

        <div className="space-y-3 tabular-nums">
          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-primary)]">
                {isEn ? 'GIS-Forge Finite Reversed-Z' : 'GIS-Forge 有限 Reversed-Z'}
              </span>
              <span className="font-mono font-semibold text-[var(--success)]">{reversedHealth}%</span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[var(--accent)] to-[var(--success)] transition-[width] duration-200"
                style={{ width: `${reversedHealth}%` }}
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--text-secondary)]">
                {isEn ? 'Standard 24-bit Depth' : '传统正序 24-bit 深度'}
              </span>
              <span
                className={`font-mono font-semibold ${
                  zFightingRisk ? 'text-[var(--error)]' : 'text-[var(--amber)]'
                }`}
              >
                {legacyHealth}% {zFightingRisk ? (isEn ? '· Z-Fighting' : '· 严重闪烁') : ''}
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${
                  zFightingRisk ? 'bg-[var(--error)]' : 'bg-[var(--amber)]'
                }`}
                style={{ width: `${legacyHealth}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      <div
        translate="no"
        className="rounded-lg border border-[var(--border)] bg-[var(--bg-code)] px-3 py-2 font-mono text-[11px] text-cyan-200"
      >
        clearDepth = 0.0 · compare = &apos;greater-equal&apos; · float32
      </div>
    </SpotlightCard>
  );
}

/**
 * 微交互模拟器 3：动态流光 FrameGraph 渲染流水线交互卡片。
 *
 * @param props - 当前界面语言
 * @returns 可点击探测的 GPU 渲染流水线卡片
 * @example <FrameGraphPipelineWidget locale="zh" />
 * @stability internal
 */
export function FrameGraphPipelineWidget({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  const stages = [
    { id: 'UPDATE', budget: '≤ 2.5 ms', zh: '相机平滑插值、SSE LOD 瓦片调度与 Worker 并行解码', en: 'Camera interpolation, SSE LOD tile scheduling & Worker decode' },
    { id: 'COMPUTE', budget: '≤ 1.5 ms', zh: 'GPU Compute 视锥剔除、并行基数排序与标注碰撞避让', en: 'GPU Compute frustum culling, radix sort & label collision' },
    { id: 'SCENE', budget: '≤ 6.0 ms', zh: '按投影分组的主渲染 Pass 与模块化 WGSL 着色器装配', en: 'Grouped projection render passes & modular WGSL assembly' },
    { id: 'PICK', budget: '≤ 1.0 ms', zh: '异步 Color-ID 像素拾取与延迟一帧 StagingRing 读回', en: 'Async Color-ID pixel picking & non-blocking StagingRing readback' },
  ] as const;

  const [activeIdx, setActiveIdx] = useState(1);
  const current = stages[activeIdx] ?? stages[0]!;

  return (
    <SpotlightCard className="flex flex-col justify-between p-5 lg:col-span-4">
      <div>
        <div className="flex items-center justify-between">
          <span translate="no" className="font-mono text-[11px] font-semibold text-[var(--accent)]">
            FrameGraph · 60 FPS
          </span>
          <span className="font-mono text-[11px] text-[var(--success)] tabular-nums">{current.budget}</span>
        </div>
        <h3 className="mt-1.5 font-display text-lg font-semibold text-[var(--text-primary)]">
          {isEn ? 'Live GPU Render Graph' : '全流水线 GPU 帧图调度'}
        </h3>
      </div>

      {/* 动态流光节点轨道 */}
      <div className="relative my-4">
        <svg viewBox="0 0 280 20" className="mb-1 h-4 w-full text-[var(--accent)]" fill="none" aria-hidden="true">
          <line x1="20" y1="10" x2="260" y2="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
          <line x1="20" y1="10" x2="260" y2="10" stroke="currentColor" strokeWidth="2" className="animate-signal-dash" />
        </svg>
        <div className="grid grid-cols-4 gap-1.5">
          {stages.map((st, idx) => {
            const active = idx === activeIdx;
            return (
              <button
                key={st.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveIdx(idx)}
                className={`rounded-lg border px-1.5 py-2 font-mono text-[10px] font-semibold transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)] shadow-[0_0_18px_-4px_var(--accent-glow)]'
                    : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {st.id}
              </button>
            );
          })}
        </div>
      </div>

      <p className="min-h-[42px] text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
        {isEn ? current.en : current.zh}
      </p>
    </SpotlightCard>
  );
}

/**
 * 微交互模拟器 4：Split-Double + RTC 街道级高精度缩放防抖演示器。
 *
 * @param props - 当前界面语言
 * @returns 可拖动缩放级别的防抖对比卡片
 * @example <SplitDoubleZoomWidget locale="zh" />
 * @stability internal
 */
export function SplitDoubleZoomWidget({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  const [zoom, setZoom] = useState(20);
  // zoom >= 18 时单精度 f32 出现肉眼可见顶点量化抖动
  const f32JitterPx = zoom < 16 ? 0.05 : Number((Math.pow(2, zoom - 16) * 0.65).toFixed(1));
  const jitterOffset = zoom >= 18 ? Math.min(12, (zoom - 17) * 2.4) : 0;

  return (
    <SpotlightCard className="flex flex-col justify-between p-5 lg:col-span-4">
      <div>
        <div className="flex items-center justify-between">
          <span translate="no" className="font-mono text-[11px] font-semibold text-[var(--accent)]">
            Split-Double + RTC
          </span>
          <span className="font-mono text-[11px] font-semibold text-[var(--accent)] tabular-nums">
            Z{zoom}
          </span>
        </div>
        <h3 className="mt-1.5 font-display text-lg font-semibold text-[var(--text-primary)]">
          {isEn ? 'Sub-Millimeter Street Zoom' : '高倍率双精度防抖动'}
        </h3>
      </div>

      <div className="my-4 space-y-3">
        <div className="grid grid-cols-2 gap-2 text-center font-mono text-[11px] tabular-nums">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-code)] p-2.5">
            <div className="text-[10px] text-slate-400">Float32 Raw</div>
            <div
              style={{ transform: `translateX(${jitterOffset}px)` }}
              className="mt-1.5 text-sm font-bold text-rose-400 transition-transform duration-150"
            >
              ±{f32JitterPx} px
            </div>
          </div>
          <div className="rounded-lg border border-[var(--accent)]/40 bg-[var(--bg-code)] p-2.5">
            <div className="text-[10px] text-cyan-300">Split-Double</div>
            <div className="mt-1.5 text-sm font-bold text-emerald-400">0.00 px</div>
          </div>
        </div>

        <div>
          <label htmlFor="home-rtc-zoom" className="sr-only">
            {isEn ? 'Zoom level' : '缩放级别'}
          </label>
          <input
            id="home-rtc-zoom"
            type="range"
            min={8}
            max={22}
            value={zoom}
            onChange={(ev) => setZoom(Number(ev.target.value))}
            className="w-full accent-[var(--accent)]"
          />
        </div>
      </div>

      <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
        {isEn
          ? 'Automatic high/low 64-bit split activates on ECEF and Mercator zoom ≥ 18.'
          : 'ECEF 与墨卡托 Z≥18 自动拆分高低双浮点，彻底消除建筑边线跳动。'}
      </p>
    </SpotlightCard>
  );
}

/**
 * 微交互模拟器 5：按需 Tree-Shaking L6 预设包体积动态光环仪表。
 *
 * @param props - 当前界面语言
 * @returns 可切换预设包的发光环形计量卡片
 * @example <PresetFootprintGaugeWidget locale="zh" />
 * @stability internal
 */
export function PresetFootprintGaugeWidget({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  const presets = [
    { id: 'Map2D', kb: 120, noteZh: '正交 2D 矢量/栅格', noteEn: 'Ortho 2D maps' },
    { id: 'Map25D', kb: 155, noteZh: '倾斜建筑拉伸与拾取', noteEn: 'Tilted 3D buildings' },
    { id: 'Globe3D', kb: 195, noteZh: 'WGS84 真球体与大气', noteEn: 'WGS84 globe & sky' },
    { id: 'MapFull', kb: 350, noteZh: '2D/2.5D/3D 全融合', noteEn: 'Unified full stack' },
  ] as const;

  const [selectedIdx, setSelectedIdx] = useState(0);
  const current = presets[selectedIdx] ?? presets[0]!;
  const circumference = 2 * Math.PI * 34;
  const dashOffset = circumference * (1 - current.kb / 420);

  return (
    <SpotlightCard className="flex flex-col justify-between p-5 lg:col-span-4">
      <div className="flex items-center justify-between">
        <div>
          <span translate="no" className="font-mono text-[11px] font-semibold text-[var(--accent)]">
            0 External Deps
          </span>
          <h3 className="mt-1 font-display text-lg font-semibold text-[var(--text-primary)]">
            {isEn ? 'Tree-Shakable Footprints' : '按需裁剪轻量体积'}
          </h3>
        </div>

        {/* 动态发光圆环体积仪表 */}
        <div className="relative flex size-20 shrink-0 items-center justify-center">
          <svg viewBox="0 0 84 84" className="size-20 -rotate-90" aria-hidden="true">
            <circle cx="42" cy="42" r="34" fill="none" stroke="var(--border)" strokeWidth="6" />
            <circle
              cx="42"
              cy="42"
              r="34"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-500 ease-out"
            />
          </svg>
          <div className="absolute text-center font-mono leading-tight tabular-nums">
            <div className="text-[13px] font-bold text-[var(--text-primary)]">{current.kb}</div>
            <div className="text-[9px] text-[var(--text-muted)]">KB gz</div>
          </div>
        </div>
      </div>

      <div className="my-3 grid grid-cols-2 gap-1.5">
        {presets.map((p, idx) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={idx === selectedIdx}
            onClick={() => setSelectedIdx(idx)}
            translate="no"
            className={`rounded-lg border px-2 py-1.5 font-mono text-[11px] font-semibold transition-colors ${
              idx === selectedIdx
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {p.id}
          </button>
        ))}
      </div>

      <p className="text-[12px] text-[var(--text-secondary)]">
        {isEn ? current.noteEn : current.noteZh} · {isEn ? 'Named exports only' : '全命名导出无副作用'}
      </p>
    </SpotlightCard>
  );
}

/** L0–L6 七层架构说明数据。 */
const ARCH_SLABS = [
  { level: 'L6', titleZh: '预设组合根', titleEn: 'L6 Presets Root', pkgs: 'Map2D · Map25D · Globe3D · MapFull', descZh: '面向业务的开箱即用顶层入口，按需打包零冗余。', descEn: 'Tree-shakable top-level map & globe presets.' },
  { level: 'L5', titleZh: '扩展与后处理', titleEn: 'L5 Extensions & FX', pkgs: 'EP1–EP6 · Draw/Measure · Bloom/Shadow', descZh: '6 大安全扩展点，单扩展故障连续 5 次自动熔断隔离。', descEn: '6 sandboxed extension points with auto circuit-breaking.' },
  { level: 'L4', titleZh: '场景图与图层', titleEn: 'L4 Scene & Layers', pkgs: 'SceneGraph · StyleEngine · Terrain · 3DTiles', descZh: '统一多维场景图、MapLibre 样式求值与 GPU 地形图层。', descEn: 'Unified scene graph, MapLibre styles & GPU terrain layers.' },
  { level: 'L3', titleZh: '调度与相机', titleEn: 'L3 Runtime & Camera', pkgs: 'FrameScheduler · TileSSE · WorkerPool · Morph', descZh: '60 FPS 帧预算调度、SSE 瓦片四叉树与多线程并行解码。', descEn: '60 FPS scheduler, SSE quadtree & parallel worker decoding.' },
  { level: 'L2', titleZh: '渲染图与 WGSL', titleEn: 'L2 RenderGraph & WGSL', pkgs: 'ShaderAssembler · Reversed-Z · Picking · Compute', descZh: '模块化着色器装配、强制有限 Reversed-Z 与异步拾取。', descEn: 'Modular WGSL assembler, finite Reversed-Z & async picking.' },
  { level: 'L1', titleZh: 'GPU 显存托管', titleEn: 'L1 GPU Resources', pkgs: 'DeviceManager · BufferPool · StagingRing 4MB×3', descZh: '统一显存池、三重缓冲上传环与硬件驱动差异适配。', descEn: 'Pooled GPUBuffers, triple-buffered upload ring & driver probes.' },
  { level: 'L0', titleZh: '零依赖数学核心', titleEn: 'L0 Math & Analysis', pkgs: 'Float64/Split-Double · R-Tree · 9 Spatial Analyses', descZh: '100% 自研几何数学、空间索引与 9 大浏览器空间分析。', descEn: '100% self-authored geodesics, spatial trees & 9 analysis ops.' },
] as const;

/**
 * 交互式 3D 立体爆炸 L0–L6 七层架构堆叠器：悬停或点击任意层级滑出高亮。
 *
 * @param props - 当前界面语言
 * @returns 立体架构交互面板
 * @example <ExplodedArchitectureStack locale="zh" />
 * @stability internal
 */
export function ExplodedArchitectureStack({ locale }: { readonly locale: StudioLocale }): ReactElement {
  const isEn = locale === 'en';
  const [activeIdx, setActiveIdx] = useState(0);
  const activeSlab = ARCH_SLABS[activeIdx] ?? ARCH_SLABS[0]!;

  return (
    <div className="flex flex-col justify-between gap-5">
      <div className="space-y-1.5">
        {ARCH_SLABS.map((slab, idx) => {
          const active = idx === activeIdx;
          return (
            <button
              key={slab.level}
              type="button"
              aria-pressed={active}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => setActiveIdx(idx)}
              style={{
                transform: active ? 'translate3d(12px, 0, 0)' : 'translate3d(0, 0, 0)',
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-[transform,border-color,background-color,box-shadow] duration-200 ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-[0_8px_28px_-10px_var(--accent-glow)]'
                  : 'border-[var(--border)] bg-[var(--bg-panel)]/80 hover:border-[var(--border-active)]'
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  translate="no"
                  className={`flex size-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--accent)]'
                  }`}
                >
                  {slab.level}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                    {isEn ? slab.titleEn : slab.titleZh}
                  </div>
                  <div translate="no" className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                    {slab.pkgs}
                  </div>
                </div>
              </div>
              {active && <Check aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />}
            </button>
          );
        })}
      </div>

      {/* 选中层级的实时架构契约卡片 */}
      <div className="rounded-xl border border-[var(--border-active)] bg-[var(--bg-elevated)]/90 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-[var(--accent)]">
            <Layers aria-hidden="true" className="size-3.5" />
            <span translate="no">{activeSlab.level}</span>
            <span>·</span>
            <span>{isEn ? activeSlab.titleEn : activeSlab.titleZh}</span>
          </span>
          <span translate="no" className="rounded-full bg-[var(--success)]/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--success)]">
            0 violations
          </span>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          {isEn ? activeSlab.descEn : activeSlab.descZh}
        </p>
      </div>
    </div>
  );
}

/** 轻量零依赖 TypeScript 语法高亮渲染器。 */
const TS_TOKEN_RE =
  /(\/\/[^\n]*|'[^']*'|`[^`]*`|\b(?:import|from|const|let|await|new|export|return)\b|\b(?:MapFull|Globe3D|BufferOps|BooleanOps|GridOps|ShaderAssembler)\b|\b\d+(?:[._]\d+)*\b)/g;

/**
 * 以零外部依赖对 TypeScript 代码进行霓虹语法高亮展示。
 *
 * @param props - 源码字符串
 * @returns 带颜色高亮的 `<pre><code>` 区块
 * @example <HighlightedCodeBlock code="const x = 1;" />
 * @stability internal
 */
export function HighlightedCodeBlock({ code }: { readonly code: string }): ReactElement {
  const lines = code.split('\n');

  return (
    <pre className="flex-1 overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.75] text-slate-200">
      <code>
        {lines.map((line, lineIdx) => {
          const parts = line.split(TS_TOKEN_RE);
          return (
            <div key={lineIdx} className="flex gap-4">
              <span
                aria-hidden="true"
                className="w-5 shrink-0 select-none text-right text-[11px] text-slate-600 tabular-nums"
              >
                {lineIdx + 1}
              </span>
              <span className="min-w-0 whitespace-pre">
                {parts.map((part, pIdx) => {
                  if (!part) return null;
                  if (part.startsWith('//')) {
                    return <span key={pIdx} className="text-slate-500 italic">{part}</span>;
                  }
                  if (part.startsWith("'") || part.startsWith('`')) {
                    return <span key={pIdx} className="text-emerald-300">{part}</span>;
                  }
                  if (/^(import|from|const|let|await|new|export|return)$/.test(part)) {
                    return <span key={pIdx} className="text-indigo-400 font-medium">{part}</span>;
                  }
                  if (/^(MapFull|Globe3D|BufferOps|BooleanOps|GridOps|ShaderAssembler)$/.test(part)) {
                    return <span key={pIdx} className="text-cyan-300 font-semibold">{part}</span>;
                  }
                  if (/^\d/.test(part)) {
                    return <span key={pIdx} className="text-amber-300">{part}</span>;
                  }
                  return <span key={pIdx}>{part}</span>;
                })}
              </span>
            </div>
          );
        })}
      </code>
    </pre>
  );
}

/** 轻量引擎架构指标图标导出复用。 */
export const HomeMetricIcon = Cpu;
