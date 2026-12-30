/**
 * @file 全局命令、地名/坐标与 API 符号快速跳转面板（⌘K / Ctrl+K）。
 * 整合离线 Natural Earth 地名与度分秒坐标解析（place-search / local-places）、
 * 按需懒加载的全库 API 轻量符号索引以及门户全部快捷入口。
 */

import * as React from 'react';
import {
  Activity,
  Compass,
  FileCode2,
  FlaskConical,
  Home,
  MapPin,
  Search,
  Wrench,
} from 'lucide-react';
import { searchLocalPlaces } from '../components/toolbar/local-places.ts';
import {
  createPlaceSearch,
  parseSearchInput,
  type SearchCandidate,
} from '../components/toolbar/place-search.ts';
import {
  loadApiSearchIndex,
  searchLightweightApiIndex,
  type LightweightApiHit,
} from './api-docs/search-index.ts';
import type { ApiSearchIndexEntry } from './api-docs/types.ts';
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
  /** 导航至指定一级页面与可选场景/抽屉/API 符号目标。 */
  readonly onNavigate: (
    page: StudioPageId,
    options?: {
      scene?: StudioSceneId;
      rail?: WorkbenchRailId;
      apiPkg?: string;
      apiSymbol?: string;
      apiMember?: string;
      flyTo?: [number, number];
      zoom?: number;
    },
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
 * API 符号/方法名（如 `MapFull`、`BufferOps`、`setMode`）或模块关键词快速直达。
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
  const [apiIndex, setApiIndex] = React.useState<readonly ApiSearchIndexEntry[] | null>(null);

  const endpoint = import.meta.env.VITE_GEOCODER_URL as string | undefined;
  const placeSearch = React.useMemo(
    () => createPlaceSearch(searchLocalPlaces, endpoint),
    [endpoint],
  );

  // 打开面板时按需懒加载轻量 API 符号索引（仅首次触发一次网络/chunk 加载）。
  React.useEffect(() => {
    if (!open || apiIndex) return;
    let alive = true;
    void loadApiSearchIndex().then((entries) => {
      if (alive) {
        setApiIndex(entries);
      }
    });
    return () => {
      alive = false;
    };
  }, [open, apiIndex]);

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
        id: 'go-workbench',
        titleZh: '进入在线体验工作台（纯净基础地球与多维视图）',
        titleEn: 'Open Live Studio Workbench (Base Earth & 2D/2.5D/3D)',
        groupZh: '工作台',
        groupEn: 'Studio',
        keywords: 'workbench 在线体验 工作台 地图 地球 2d 2.5d 3d',
        icon: Compass,
        run: () => onNavigate('workbench', { scene: 'default', rail: 'scenes' }),
      },
      {
        id: 'go-workbench-analysis',
        titleZh: '打开工作台空间分析工具（9 大纯自研算法）',
        titleEn: 'Open Workbench Spatial Analysis Tools (9 Modules)',
        groupZh: '空间分析',
        groupEn: 'Analysis',
        keywords: 'analysis 分析 缓冲 buffer boolean 布尔 voronoi 视域 viewshed 坡度 contour',
        icon: Wrench,
        run: () => onNavigate('workbench', { scene: 'default', rail: 'analysis' }),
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
        id: 'go-api',
        titleZh: '查阅 API 文档（49 个子包与全部公开符号参考）',
        titleEn: 'Open API Docs (49 Packages & Public Symbol Reference)',
        groupZh: 'API 文档',
        groupEn: 'API Docs',
        keywords: 'api docs 文档 接口 参考 reference preset map2d map25d globe3d mapfull core analysis',
        icon: FileCode2,
        run: () => onNavigate('api'),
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

  const apiHits: readonly LightweightApiHit[] = React.useMemo(() => {
    if (!apiIndex || !query.trim()) return [];
    return searchLightweightApiIndex(apiIndex, query, 6);
  }, [apiIndex, query]);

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
                ? 'Search places, coordinates (116.40, 39.91), or API symbols (MapFull, BufferOps)…'
                : '输入地名、经纬度（116.40, 39.91）或 API 符号（MapFull、setMode、BufferOps）…'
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
                      scene: 'default',
                      flyTo: [...cand.center],
                      zoom: cand.zoom ?? 12,
                    });
                    onClose();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <MapPin aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {cand.id === 'coordinate'
                        ? isEn
                          ? 'Fly to Coordinates'
                          : '飞行到此坐标'
                        : cand.name}
                    </span>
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

          {/* 实时 API 符号直达候选 */}
          {apiHits.length > 0 && (
            <div className="mb-2">
              <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                {isEn ? 'API Reference Symbols' : 'API 公开符号直达'}
              </div>
              {apiHits.map(({ entry, matchedMember }) => (
                <button
                  key={`${entry.pkg}:${entry.name}:${matchedMember ?? ''}`}
                  type="button"
                  onClick={() => {
                    onNavigate('api', {
                      apiPkg: entry.pkg,
                      apiSymbol: entry.name,
                      ...(matchedMember ? { apiMember: matchedMember } : {}),
                    });
                    onClose();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FileCode2 aria-hidden="true" className="size-4 shrink-0 text-[var(--accent)]" />
                    <span className="min-w-0 truncate">
                      <span translate="no" className="font-mono font-semibold text-[var(--text-primary)]">
                        {entry.name}
                        {matchedMember ? `.${matchedMember}` : ''}
                      </span>
                      <span className="ml-2 text-[11px] text-[var(--text-muted)]">
                        {isEn ? (entry.summaryEn ?? entry.summary) : entry.summary}
                      </span>
                    </span>
                  </span>
                  <span
                    translate="no"
                    className="shrink-0 rounded bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent)]"
                  >
                    {entry.pkg}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* 快捷场景与功能跳转 */}
          <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
            {isEn ? 'Navigation & Modules' : '页面与功能直达'}
          </div>
          {filteredActions.length === 0 && apiHits.length === 0 && placeResults.length === 0 ? (
            <div aria-live="polite" className="px-2.5 py-4 text-center text-[var(--text-secondary)]">
              {isEn
                ? 'No match found. Try an API symbol (MapFull, BufferOps) or coordinates (116.40, 39.91).'
                : '未找到匹配项。可尝试输入 API 符号（如 MapFull、BufferOps）或经纬度（116.40, 39.91）。'}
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
