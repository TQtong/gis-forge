/**
 * @file 30 秒交互操作指南弹窗。
 * 面向首次体验用户与集成开发者，集中说明 2D/2.5D/3D 手势、快捷键与实时代码同步流。
 */

import * as React from 'react';
import { Code2, Compass, Keyboard, Layers, MousePointerClick, X } from 'lucide-react';
import { getStudioMessages } from './i18n.ts';
import type { StudioLocale } from './types.ts';

/** 操作指南弹窗属性。 */
export interface GuideModalProps {
  /** 是否打开弹窗。 */
  readonly open: boolean;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 关闭弹窗回调。 */
  readonly onClose: () => void;
}

/**
 * 渲染 30 秒上手指南弹窗，支持 `Escape` 键与遮罩点击关闭。
 *
 * @param props - 弹窗开关与关闭回调
 * @returns 模态对话框元素，关闭时返回 null
 * @example <GuideModal open={guideOpen} locale="zh" onClose={() => setGuideOpen(false)} />
 * @stability internal
 */
export function GuideModal({ open, locale, onClose }: GuideModalProps): React.ReactElement | null {
  const t = getStudioMessages(locale);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isEn = locale === 'en';
  const cards = [
    {
      icon: Compass,
      title: isEn ? '1. Seamless 2D / 2.5D / 3D Navigation' : '1. 无缝多维视图操控',
      desc: isEn
        ? 'Left-drag to pan, wheel to zoom, right-drag or middle-drag to tilt & rotate in 2.5D/3D. Switch dimensions anytime without rebuilding layers.'
        : '左键拖拽平移、滚轮缩放、右键或中键拖拽倾斜与旋转（2D 自动锁定正北正俯视）。随时无缝切换 2D / 2.5D / 3D，图层零重建。',
    },
    {
      icon: Layers,
      title: isEn ? '2. Live Layers & Drag-and-Drop GeoJSON' : '2. 真实图层控制与数据拖入',
      desc: isEn
        ? 'Toggle visibility, adjust terrain exaggeration (0–3×), switch basemaps, or drag any local .geojson file onto the WebGPU viewport.'
        : '支持开关图层显隐、实时调节地形夸张倍数（0–3×）、切换底图服务，或直接拖拽本地 .geojson 文件到画布即刻叠加渲染。',
    },
    {
      icon: MousePointerClick,
      title: isEn ? '3. Draw, Measure & 9 Spatial Analyses' : '3. 交互标绘、测距与 9 大空间分析',
      desc: isEn
        ? 'Run geodesic distance/area measurement, GPU Color-ID picking, buffer, boolean clipping, contours, Voronoi, viewshed, slope, and Jenks online.'
        : '内置 WebGPU 绘制、椭球大地线测距/测面、GPU Color-ID 要素拾取，以及缓冲、布尔叠加、等高线、Voronoi、视域、坡度、Jenks 等 9 大在线分析。',
    },
    {
      icon: Code2,
      title: isEn ? '4. Learn SDK via Live Code & Sandcastle' : '4. 实时代码联动与功能实验室',
      desc: isEn
        ? 'Every adjustment in Live Studio generates ready-to-copy TypeScript SDK code on the right. Use Examples Lab to edit and run demos live.'
        : '在线体验工作台的每次参数调整与分析运行都会在右侧「实时代码」同步生成标准 TypeScript；亦可在功能实验室修改并实时运行示例代码。',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-guide-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-[var(--border-active)] bg-[var(--bg-panel)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 id="studio-guide-title" className="text-base font-semibold text-[var(--text-primary)]">
              {t.guide.title}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t.guide.subtitle}</p>
          </div>
          <button
            type="button"
            aria-label={isEn ? 'Close guide' : '关闭操作指南'}
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-panel-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {cards.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg-input)] p-3.5"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                  <Icon className="size-4 shrink-0 text-[var(--accent)]" />
                  <span>{item.title}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">{item.desc}</p>
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Keyboard className="size-3.5 text-[var(--accent)]" />
              {isEn ? 'Shortcuts:' : '常用快捷键：'}
            </span>
            <span>
              <kbd className="rounded border border-[var(--border-active)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[11px]">
                ⌘K / Ctrl+K
              </kbd>{' '}
              {isEn ? 'Command Palette' : '全局搜索与跳转'}
            </span>
            <span>
              <kbd className="rounded border border-[var(--border-active)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[11px]">
                Esc
              </kbd>{' '}
              {isEn ? 'Cancel tool / close dialog' : '取消工具或关闭弹窗'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90"
          >
            {t.guide.gotIt}
          </button>
        </div>
      </div>
    </div>
  );
}
