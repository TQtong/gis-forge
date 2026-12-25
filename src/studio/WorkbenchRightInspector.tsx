/**
 * @file 在线体验工作台右侧 3 页签检查器（属性 / 样式 / 实时代码）。
 * 负责展示 GPU Color-ID 拾取要素详情、实时图层样式滑块调节，以及与当前工作台状态双向同步的 SDK 代码。
 */

import { useState, type ReactElement } from 'react';
import {
  Check,
  Code2,
  Compass,
  Copy,
  ExternalLink,
  Info,
  Palette,
  X,
} from 'lucide-react';
import { getStudioMessages } from './i18n.ts';
import type {
  ActiveStyleState,
  CameraTelemetry,
  InspectorTabId,
  SelectedFeatureInfo,
  StudioLocale,
  StudioViewMode,
} from './types.ts';

/** 样式面板可选主色调色板。 */
const STYLE_SWATCHES = ['#2dd4bf', '#38bdf8', '#34d399', '#e5a93c', '#f97316', '#f87171'] as const;

/** 工作台右侧检查器 Props 契约。 */
export interface WorkbenchRightInspectorProps {
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 面板是否展开。 */
  readonly open: boolean;
  /** 关闭检查器。 */
  readonly onClose: () => void;
  /** 当前激活页签。 */
  readonly activeTab: InspectorTabId;
  /** 切换页签。 */
  readonly onSelectTab: (tab: InspectorTabId) => void;
  /** 当前视图维度。 */
  readonly viewMode: StudioViewMode;
  /** 当前场景是否支持建筑高度拉伸。 */
  readonly supportsExtrusion: boolean;
  /** 当前场景是否挂载真实地形。 */
  readonly supportsTerrain: boolean;
  /** 当前相机实时遥测。 */
  readonly camera: CameraTelemetry;
  /** 最新拾取或选中的地理要素。 */
  readonly selectedFeature: SelectedFeatureInfo | null;
  /** 当前样式状态。 */
  readonly styleState: ActiveStyleState;
  /** 更新样式状态并实时应用到 WebGPU 图层。 */
  readonly onChangeStyle: (patch: Partial<ActiveStyleState>) => void;
  /** 实时生成的 TypeScript SDK 代码。 */
  readonly liveCode: string;
  /** 跳转至功能实验室查看可运行示例。 */
  readonly onOpenExamples: () => void;
}

/**
 * 渲染工作台右侧 3 页签属性、样式与实时代码检查器。
 *
 * @param props - 检查器受控状态与回调
 * @returns 检查器容器或 null（收起时）
 * @example <WorkbenchRightInspector {...props} />
 * @stability internal
 */
export function WorkbenchRightInspector(props: WorkbenchRightInspectorProps): ReactElement | null {
  const [copied, setCopied] = useState(false);

  if (!props.open) return null;

  const { locale, activeTab } = props;
  const t = getStudioMessages(locale);

  const handleCopyCode = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(props.liveCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const tabs: readonly { readonly id: InspectorTabId; readonly label: string; readonly icon: ReactElement }[] = [
    { id: 'attributes', label: t.workbench.tabAttributes, icon: <Info aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'style', label: t.workbench.tabStyle, icon: <Palette aria-hidden="true" className="h-3.5 w-3.5" /> },
    { id: 'code', label: t.workbench.tabCode, icon: <Code2 aria-hidden="true" className="h-3.5 w-3.5" /> },
  ];

  return (
    <aside
      aria-label={locale === 'en' ? 'Feature, style, and code inspector' : '属性、样式与实时代码检查器'}
      className="z-20 flex h-full w-[320px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg-panel)]"
    >
      {/* 顶部页签切换条 */}
      <div className="flex items-center justify-between border-b border-[var(--border)] px-2.5 py-2">
        <div role="tablist" aria-label={locale === 'en' ? 'Inspector panels' : '检查器页签'} className="flex items-center gap-1">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => props.onSelectTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={props.onClose}
          title={locale === 'en' ? 'Close inspector' : '关闭右侧面板'}
          aria-label={locale === 'en' ? 'Close inspector' : '关闭右侧面板'}
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {/* 主体内容 */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 space-y-3.5">
        {/* 页签 1：属性与 GPU 拾取详情 */}
        {activeTab === 'attributes' && (
          <>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                  {locale === 'en' ? 'Picked Feature & Elevation' : '要素拾取与高程读数'}
                </span>
                <span
                  translate="no"
                  className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent)]"
                >
                  GPU Color-ID
                </span>
              </div>

              {props.selectedFeature ? (
                <div className="space-y-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {props.selectedFeature.title}
                    </div>
                    <div translate="no" className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                      layer: {props.selectedFeature.layerId} · source: {props.selectedFeature.sourceId}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 tabular-nums">
                    <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                      <div translate="no" className="text-[10px] text-[var(--text-muted)]">WGS84 Lon / Lat</div>
                      <div className="font-mono text-[11px] text-[var(--text-primary)]">
                        {props.selectedFeature.coordinates[0].toFixed(4)},{' '}
                        {props.selectedFeature.coordinates[1].toFixed(4)}
                      </div>
                    </div>
                    <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {locale === 'en' ? 'Elevation' : '地表高程'}
                      </div>
                      <div className="font-mono text-[11px] font-semibold text-[var(--success)]">
                        {props.selectedFeature.elevation !== null
                          ? `${props.selectedFeature.elevation.toFixed(1)}\u00A0m`
                          : '0.0\u00A0m'}
                      </div>
                    </div>
                  </div>

                  {Object.keys(props.selectedFeature.properties).length > 0 && (
                    <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--bg-panel)]">
                      {Object.entries(props.selectedFeature.properties)
                        .slice(0, 10)
                        .map(([key, val]) => (
                          <div key={key} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
                            <span translate="no" className="shrink-0 font-mono text-[var(--text-muted)]">{key}</span>
                            <span className="min-w-0 truncate font-mono text-[var(--text-primary)]">
                              {typeof val === 'object' ? JSON.stringify(val) : String(val)}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                  {locale === 'en'
                    ? 'Click any building, marker, analysis result, or terrain point on the WebGPU canvas to run async queryRenderedFeatures() and read live elevation.'
                    : '点击画布上的任意建筑、山峰地标、分析结果或地表位置，即可异步触发 GPU Color-ID 要素查询与高程采样。'}
                </p>
              )}
            </div>

            {/* 相机姿态实时状态 */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                <Compass aria-hidden="true" className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>{locale === 'en' ? 'Live Camera Pose' : '实时相机姿态'}</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-muted)]">Lon / Lat</div>
                  <div className="text-[var(--text-primary)]">
                    {props.camera.center[0].toFixed(3)}, {props.camera.center[1].toFixed(3)}
                  </div>
                </div>
                <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-muted)]">Mode / Zoom</div>
                  <div className="text-[var(--accent)]">
                    {props.viewMode.toUpperCase()} Z{props.camera.zoom.toFixed(2)}
                  </div>
                </div>
                <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-muted)]">Pitch</div>
                  <div className="text-[var(--text-primary)]">{props.camera.pitch.toFixed(1)}°</div>
                </div>
                <div className="rounded-md bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-muted)]">Bearing</div>
                  <div className="text-[var(--text-primary)]">{props.camera.bearing.toFixed(1)}°</div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* 页签 2：实时样式调节 */}
        {activeTab === 'style' && (
          <div className="space-y-3">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 space-y-3">
              <div>
                <div className="mb-2 text-[11.5px] font-semibold text-[var(--text-primary)]">
                  {locale === 'en' ? 'Accent / Overlay Color' : '矢量与叠加图层主色'}
                </div>
                <div className="flex flex-wrap gap-2">
                  {STYLE_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-pressed={props.styleState.primaryColor === hex}
                      onClick={() => props.onChangeStyle({ primaryColor: hex })}
                      aria-label={locale === 'en' ? `Set layer color ${hex}` : `设置图层主色 ${hex}`}
                      className={`h-7 w-7 rounded-full border-2 transition-transform ${
                        props.styleState.primaryColor === hex
                          ? 'scale-110 border-[var(--text-primary)] shadow-md'
                          : 'border-transparent opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-[11.5px]">
                  <label htmlFor="wb-style-opacity" className="text-[var(--text-primary)]">
                    {locale === 'en' ? 'Vector Opacity' : '主图层不透明度'}
                  </label>
                  <span className="font-mono text-[var(--accent)] tabular-nums">
                    {Math.round(props.styleState.opacity * 100)}%
                  </span>
                </div>
                <input
                  id="wb-style-opacity"
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={props.styleState.opacity}
                  onChange={(ev) => props.onChangeStyle({ opacity: Number(ev.target.value) })}
                  className="mt-1.5 w-full accent-[var(--accent)]"
                />
              </div>

              {props.supportsExtrusion && (
                <div>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <label htmlFor="wb-style-extrusion" className="text-[var(--text-primary)]">
                      {locale === 'en' ? 'Extrusion Height' : '建筑拉伸高度覆盖'}
                    </label>
                    <span className="font-mono text-[var(--accent)] tabular-nums">
                      {Math.round(props.styleState.extrusionHeight)}&nbsp;m
                    </span>
                  </div>
                  <input
                    id="wb-style-extrusion"
                    type="range"
                    min={24}
                    max={300}
                    step={8}
                    value={props.styleState.extrusionHeight}
                    onChange={(ev) =>
                      props.onChangeStyle({ extrusionHeight: Number(ev.target.value) })
                    }
                    className="mt-1.5 w-full accent-[var(--accent)]"
                  />
                </div>
              )}

              {props.supportsTerrain && (
                <div>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <label htmlFor="wb-style-terrain" className="text-[var(--text-primary)]">
                      {locale === 'en' ? 'Terrain Exaggeration' : '地形高程夸张倍数'}
                    </label>
                    <span className="font-mono text-[var(--accent)] tabular-nums">
                      {props.styleState.terrainExaggeration.toFixed(1)}×
                    </span>
                  </div>
                  <input
                    id="wb-style-terrain"
                    type="range"
                    min={0}
                    max={3}
                    step={0.1}
                    value={props.styleState.terrainExaggeration}
                    onChange={(ev) =>
                      props.onChangeStyle({ terrainExaggeration: Number(ev.target.value) })
                    }
                    className="mt-1.5 w-full accent-[var(--accent)]"
                  />
                </div>
              )}
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] p-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {locale === 'en'
                ? 'Style edits call map.setPaintProperty() directly on WebGPU uniforms without rebuilding vertex buffers, and immediately sync to the Live Code tab.'
                : '样式调节通过 `map.setPaintProperty()` 实时更新 WebGPU Uniform，无需重建几何顶点缓冲，并自动同步至“实时代码”页签。'}
            </div>
          </div>
        )}

        {/* 页签 3：实时同步 TypeScript 代码 */}
        {activeTab === 'code' && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-secondary)]">
                {locale === 'en' ? 'Synced to live map state' : '与当前场景/相机/分析状态实时同步'}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
              >
                {copied ? (
                  <>
                    <Check aria-hidden="true" className="h-3.5 w-3.5 text-[var(--success)]" />
                    <span aria-live="polite">{t.home.copied}</span>
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{t.home.copyCode}</span>
                  </>
                )}
              </button>
            </div>

            <pre className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--bg-code)] p-3 font-mono text-[11px] leading-relaxed text-slate-100">
              <code>{props.liveCode}</code>
            </pre>

            <button
              type="button"
              onClick={props.onOpenExamples}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] font-semibold text-[var(--accent)] transition-opacity hover:opacity-90"
            >
              <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{t.home.runInLab}</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
