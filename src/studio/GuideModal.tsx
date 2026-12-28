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
      title: isEn ? 'Navigate 2D, 2.5D & 3D' : '多维视图操控',
      desc: isEn
        ? 'Left-drag to pan or rotate the globe, scroll or right-drag to zoom, and middle-drag or Ctrl+drag to tilt and orbit in 2.5D or 3D. Switch projections anytime without rebuilding layers.'
        : '左键拖拽平移或旋转地球、滚轮或右键拖拽缩放、中键或 Ctrl+拖拽倾斜旋转。随时切换 2D / 2.5D / 3D，图层与瓦片缓存零重建。',
    },
    {
      icon: Layers,
      title: isEn ? 'Manage Layers & Local GeoJSON' : '图层管理与本地数据',
      desc: isEn
        ? 'Toggle visibility, tune terrain exaggeration (0–3×), switch basemaps, or drop any .geojson file straight onto the WebGPU viewport.'
        : '实时开关图层、调整地形高程夸张（0–3×）、切换底图，或将本地 .geojson 直接拖入画布渲染。',
    },
    {
      icon: MousePointerClick,
      title: isEn ? 'Draw, Measure & Analyze' : '标绘、量测与空间分析',
      desc: isEn
        ? 'Measure WGS84 geodesic distances and areas, pick features via GPU Color-ID, and run all 9 spatial analysis algorithms online.'
        : '支持 WGS84 椭球测距与测面、异步 GPU 要素拾取，以及缓冲、布尔、等高线、视域、坡度等 9 项空间分析。',
    },
    {
      icon: Code2,
      title: isEn ? 'Inspect Live SDK Code' : '实时代码联动与实验室',
      desc: isEn
        ? 'Every workbench action updates the TypeScript code panel on the right. Open Examples Lab to edit and run standalone demos.'
        : '工作台里的每次操作都会在右侧同步生成可复制的 TypeScript 代码，也可进入功能实验室直接修改运行。',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-guide-title"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-active)] bg-[var(--bg-panel)] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <h2 id="studio-guide-title" className="text-lg font-semibold text-[var(--text-primary)]">
              {t.guide.title}
            </h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">{t.guide.subtitle}</p>
          </div>
          <button
            type="button"
            aria-label={isEn ? 'Close guide' : '关闭操作指南'}
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
          {cards.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="space-y-1.5">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                  <span>{item.title}</span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{item.desc}</p>
              </div>
            );
          })}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Keyboard aria-hidden="true" className="size-3.5 text-[var(--accent)]" />
              {isEn ? 'Shortcuts' : '快捷键'}
            </span>
            <span>
              <kbd
                translate="no"
                className="rounded border border-[var(--border-active)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px]"
              >
                ⌘&nbsp;K
              </kbd>{' '}
              {isEn ? 'Command palette' : '搜索地点与功能'}
            </span>
            <span>
              <kbd
                translate="no"
                className="rounded border border-[var(--border-active)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px]"
              >
                Esc
              </kbd>{' '}
              {isEn ? 'Close dialog' : '取消工具或关闭窗口'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-90"
          >
            {t.guide.gotIt}
          </button>
        </div>
      </div>
    </div>
  );
}
