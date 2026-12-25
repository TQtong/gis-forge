import { type ReactElement } from 'react';

/** 规范视图模式 key（与分段按钮一一对应） */
export type CanonicalViewMode = '2d' | '2.5d' | '3d';

/** 视图模式 key（保留历史别名 `'globe'` 以兼容旧调用方） */
export type MapViewMode = CanonicalViewMode | 'globe';

/** 按钮显示顺序 */
const MODE_ORDER: readonly CanonicalViewMode[] = ['2d', '2.5d', '3d'];

/**
 * 将包含历史别名 `'globe'` 的视图模式归一化为标准 2D / 2.5D / 3D key。
 *
 * @param mode - 原始视图模式
 * @returns 归一化后的标准视图模式 key
 * @stability experimental
 * @example normalizeViewMode('globe'); // '3d'
 */
export function normalizeViewMode(mode: MapViewMode): CanonicalViewMode {
    return mode === 'globe' ? '3d' : mode;
}

/**
 * 判断视图模式是否为 3D 球体模式（同时兼容 `'3d'` 与历史别名 `'globe'`）。
 *
 * @param mode - 视图模式
 * @returns 若为 3D 球体模式返回 `true`
 * @stability experimental
 * @example isGlobeViewMode('3d'); // true
 */
export function isGlobeViewMode(mode: MapViewMode): boolean {
    return normalizeViewMode(mode) === '3d';
}

/**
 * @param mode - 归一化后的视图模式 key
 * @returns 按钮上显示的短标签
 */
function modeLabel(mode: CanonicalViewMode): string {
    if (mode === '2.5d') { return '2.5D'; }
    if (mode === '3d') { return '3D'; }
    return '2D';
}

export interface ViewModeSwitchProps {
    /** 当前激活的视图模式 */
    mode: MapViewMode;
    /** 用户点击切换时的回调 */
    onModeChange: (next: CanonicalViewMode) => void;
}

/**
 * 分段按钮组：2D / 2.5D / 3D。
 * 受控组件——由父级 `App` / `UnifiedWorkbench` 管理 `mode` 状态。
 *
 * @param props - 当前激活模式与切换回调
 * @returns 分段按钮组元素
 * @stability experimental
 * @example <ViewModeSwitch mode="3d" onModeChange={setMode} />
 */
export function ViewModeSwitch({ mode, onModeChange }: ViewModeSwitchProps): ReactElement {
    const activeMode = normalizeViewMode(mode);
    return (
        <div
            className="hidden sm:flex items-center rounded-lg bg-[var(--bg-input)] p-0.5"
            role="group"
            aria-label="视图模式"
        >
            {MODE_ORDER.map((m) => {
                const active = activeMode === m;
                return (
                    <button
                        key={m}
                        type="button"
                        onClick={() => {
                            // 已处于目标模式时忽略重复点击，避免上层误触发引擎销毁与重建。
                            if (!active) { onModeChange(m); }
                        }}
                        aria-pressed={active}
                        className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                            active
                                ? 'bg-[var(--accent)] text-white'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                    >
                        {modeLabel(m)}
                    </button>
                );
            })}
        </div>
    );
}
