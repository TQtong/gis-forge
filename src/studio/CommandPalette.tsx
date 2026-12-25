/**
 * @file 全局命令与地名/坐标快速跳转面板（⌘K / Ctrl+K）。
 * 整合现有离线 Natural Earth 地名与度分秒坐标解析（place-search / local-places）及门户全部快捷入口。
 */

import * as React from 'react';
import {
  Activity,
  BookOpen,
  Compass,
  FlaskConical,
  Home,
  Layers,
  MapPin,
  Search,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { searchLocalPlaces } from '../components/toolbar/local-places.ts';
import {
  createPlaceSearch,
  parseSearchInput,
  type SearchCandidate,
} from '../components/toolbar/place-search.ts';
import type {
  StudioLocale,
  StudioPageId,
  StudioSceneId,
  WorkbenchRailId,
} from './types.ts';

/** 全局命令面板属性。 */
export interface CommandPaletteProps {
  /** 是否打开命令面板。 */
  readonly open: boolean;
  /** 当前界面语言。 */
  readonly locale: StudioLocale;
  /** 关闭回调。 */
  readonly onClose: () => void;
  /** 导航至指定一级页面与可选场景/抽屉。 */
  readonly onNavigate: (
    page: StudioPageId,
    options?: { scene?: StudioSceneId; rail?: WorkbenchRailId; flyTo?: [number, number]; zoom?: number },
  ) => void;
}

interface QuickAction {
  /** 唯一标识。 */
  readonly id: string;
  /** 中文标题。 */
  readonly titleZh: string;
  /** 英文标题。 */
  readonly titleEn: string;
  /** 分类标签。 */
  readonly groupZh: string;
  readonly groupEn: string;
  /** 搜索关键词。 */
  readonly keywords: string;
  /** 图标组件。 */
  readonly icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  /** 触发动作。 */
  readonly run: () => void;
}

/**
 * 渲染全局 `⌘K` 命令面板：支持输入任意坐标（十进制度/度分秒）、世界城镇地名、
 * 或关键词快速进入在线场景、空间分析、功能实验室、开发者中心和引擎监控台。
 *
 * @param props - 开关状态与导航回调
 * @returns 命令面板对话框元素
 * @example <CommandPalette open={cmdOpen} locale="zh" onClose={close} onNavigate={go} />
 * @stability internal
 */
export function CommandPalette({
  open,
  locale,
  onClose,
  onNavigate,
}: CommandPaletteProps): React.ReactElement | null {
  const isEn = locale === 'en';
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState('');
  const [placeResults, setPlaceResults] = React.useState<SearchCandidate[]>([]);
  const [searching, setSearching] = React.useState(false);

  const endpoint = import.meta.env.VITE_GEOCODER_URL as string | undefined;
  const placeSearch = React.useMemo(
    () => createPlaceSearch(searchLocalPlaces, endpoint),
    [endpoint],
  );

  // 打开面板时自动聚焦并清空旧查询；监听 Escape 关闭。
  React.useEffect(() => {
    if (!open) return;
    setQuery('');
    setPlaceResults([]);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
      placeSearch.cancel();
    };
  }, [open, onClose, placeSearch]);

  // 输入文本变化时同步解析坐标或异步查询离线 Natural Earth 地名索引。
  React.useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setPlaceResults([]);
      setSearching(false);
      return;
    }
    const parsed = parseSearchInput(trimmed);
    if (parsed.kind === 'coordinate') {
      setPlaceResults([parsed.candidate]);
      setSearching(false);
      return;
    }
    if (parsed.kind !== 'place') {
      setPlaceResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    void placeSearch.search(trimmed).then((page) => {
      if (!alive) return;
      setSearching(false);
      setPlaceResults(page && !page.failed ? page.candidates.slice(0, 5) : []);
    });
    return () => {
      alive = false;
      placeSearch.cancel();
    };
  }, [open, query, placeSearch]);

  const actions = React.useMemo<QuickAction[]>(
    () => [
      {
        id: 'go-home',
        titleZh: '返回产品官网首页',
        titleEn: 'Go to Home Portal',
        groupZh: '导航',
        groupEn: 'Navigation',
        keywords: 'home 首页 官网 介绍 优势',
        icon: Home,
        run: () => onNavigate('home'),
      },
      {
        id: 'scene-huashan',
        titleZh: '华山 3D 真实地形（Quantized-Mesh GPU 位移）',
        titleEn: 'Mount Hua 3D Terrain (Quantized-Mesh GPU)',
        groupZh: '在线场景',
        groupEn: 'Live Scenes',
        keywords: 'huashan 华山 地形 terrain 3d',
        icon: Compass,
        run: () => onNavigate('workbench', { scene: 'huashan', rail: 'scenes' }),
      },
      {
        id: 'scene-harbor',
        titleZh: '江湾港 / 陆家嘴 3D 建筑群与 GPU 拾取',
        titleEn: 'Harbor / Lujiazui 3D Buildings & GPU Picking',
        groupZh: '在线场景',
        groupEn: 'Live Scenes',
        keywords: 'harbor 陆家嘴 江湾港 建筑 拾取 extrusion picking 2.5d',
        icon: Layers,
        run: () => onNavigate('workbench', { scene: 'harbor', rail: 'scenes' }),
      },
      {
        id: 'scene-globe',
        titleZh: '全球极区无缝物理地球（体积云与大气散射）',
        titleEn: 'Global Seamless 3D Globe (Atmosphere & Clouds)',
        groupZh: '在线场景',
        groupEn: 'Live Scenes',
        keywords: 'globe 地球 大气 体积云 极区 clouds atmosphere',
        icon: Sparkles,
        run: () => onNavigate('workbench', { scene: 'globe', rail: 'effects' }),
      },
      {
        id: 'scene-analysis',
        titleZh: '打开在线空间分析沙箱（缓冲 / 布尔 / 视域 / 等高线）',
        titleEn: 'Open Online Spatial Analysis Sandbox (9 Modules)',
        groupZh: '空间分析',
        groupEn: 'Analysis',
        keywords: 'analysis 分析 缓冲 buffer boolean 布尔 voronoi 视域 viewshed 坡度 contour',
        icon: Wrench,
        run: () => onNavigate('workbench', { scene: 'analysis', rail: 'analysis' }),
      },
      {
        id: 'go-examples',
        titleZh: '进入功能实验室（Sandcastle 在线代码运行）',
        titleEn: 'Open Examples Lab (Sandcastle Live Runner)',
        groupZh: '开发',
        groupEn: 'Developers',
        keywords: 'examples sandcastle 示例 实验室 code 代码',
        icon: FlaskConical,
        run: () => onNavigate('examples'),
      },
      {
        id: 'go-docs',
        titleZh: '查看开发者中心（L6 选型向导 & L0–L6 七层架构）',
        titleEn: 'Open Developer Center (Presets & 7-Layer Architecture)',
        groupZh: '开发',
        groupEn: 'Developers',
        keywords: 'docs 文档 api architecture 架构 preset map2d map25d globe3d mapfull',
        icon: BookOpen,
        run: () => onNavigate('docs'),
      },
      {
        id: 'go-telemetry',
        titleZh: '打开 WebGPU 引擎监控台（帧预算与显存）',
        titleEn: 'Open WebGPU GPU Telemetry Monitor',
        groupZh: '诊断',
        groupEn: 'Diagnostics',
        keywords: 'telemetry monitor 监控 fps gpu 显存 reversed-z',
        icon: Activity,
        run: () => onNavigate('telemetry'),
      },
    ],
    [onNavigate],
  );

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filteredActions = actions.filter((item) => {
    if (!q) return true;
    return (
      item.titleZh.toLowerCase().includes(q) ||
      item.titleEn.toLowerCase().includes(q) ||
      item.keywords.toLowerCase().includes(q)
    );
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-16 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? 'Global command palette' : '全局命令面板'}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-active)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-3 focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-inset focus-within:ring-[var(--accent)]/40">
          <Search aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
          <label htmlFor="studio-command-input" className="sr-only">
            {isEn ? 'Search places, coordinates, scenes, or modules' : '搜索地点、坐标、场景或模块'}
          </label>
          <input
            id="studio-command-input"
            ref={inputRef}
            name="studio-command-search"
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              isEn
                ? 'Type a place, coordinates (110.08, 34.485), scene or module…'
                : '输入地名、经纬度（110.08, 34.485）、场景或模块…'
            }
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close command palette' : '关闭命令面板'}
            className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-active)] hover:text-[var(--text-primary)]"
          >
            Esc
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto overscroll-contain p-2 text-xs">
          {/* 地名与坐标实时候选 */}
          {placeResults.length > 0 && (
            <div className="mb-2">
              <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                {isEn ? 'Fly to Location or Coordinates' : '飞往地点或坐标'}
              </div>
              {placeResults.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  onClick={() => {
                    onNavigate('workbench', {
                      scene: 'huashan',
                      flyTo: [...cand.center],
                      zoom: cand.zoom ?? 12,
                    });
                    onClose();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <MapPin aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-medium text-[var(--text-primary)]">{cand.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                    {cand.region || `${cand.center[0].toFixed(3)}, ${cand.center[1].toFixed(3)}`}
                  </span>
                </button>
              ))}
            </div>
          )}

          {searching && (
            <div aria-live="polite" className="px-2.5 py-1.5 text-[var(--text-secondary)]">
              {isEn ? 'Searching places…' : '正在检索全球地名索引…'}
            </div>
          )}

          {/* 快捷场景与功能跳转 */}
          <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
            {isEn ? 'Scenes, Tools & Docs' : '场景与功能直达'}
          </div>
          {filteredActions.length === 0 ? (
            <div aria-live="polite" className="px-2.5 py-4 text-center text-[var(--text-secondary)]">
              {isEn
                ? 'No match found. Try coordinates like 116.40, 39.91 or a city name.'
                : '未找到匹配项。可尝试输入经纬度（如 116.40, 39.91）或城市名。'}
            </div>
          ) : (
            filteredActions.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate text-[var(--text-primary)]">
                      {isEn ? item.titleEn : item.titleZh}
                    </span>
                  </span>
                  <span className="shrink-0 rounded bg-[var(--bg-input)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    {isEn ? item.groupEn : item.groupZh}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
