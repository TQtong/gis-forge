import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
    ViewModeSwitch,
    isGlobeViewMode,
    normalizeViewMode,
} from '../../src/components/toolbar/ViewModeSwitch.tsx';

/**
 * 提取 ViewModeSwitch 返回的按钮元素列表，便于在纯 Node 环境下断言 aria-pressed 与点击行为。
 *
 * @param mode - 传入组件的视图模式
 * @param onModeChange - 切换回调间谍函数
 * @returns 按钮 ReactElement 数组
 * @example const buttons = renderButtons('3d', vi.fn())
 */
function renderButtons(
    mode: '2d' | '2.5d' | '3d' | 'globe',
    onModeChange: (next: '2d' | '2.5d' | '3d') => void,
): Array<React.ReactElement<{ 'aria-pressed': boolean; onClick: () => void; children: string }>> {
    const tree = ViewModeSwitch({ mode, onModeChange });
    const children = (tree.props as { children: unknown }).children;
    return React.Children.toArray(children) as Array<
        React.ReactElement<{ 'aria-pressed': boolean; onClick: () => void; children: string }>
    >;
}

describe('ViewModeSwitch & canonical view mode normalization', () => {
    it('normalizes legacy "globe" alias to "3d" while preserving canonical modes', () => {
        expect(normalizeViewMode('2d')).toBe('2d');
        expect(normalizeViewMode('2.5d')).toBe('2.5d');
        expect(normalizeViewMode('3d')).toBe('3d');
        expect(normalizeViewMode('globe')).toBe('3d');

        expect(isGlobeViewMode('2d')).toBe(false);
        expect(isGlobeViewMode('2.5d')).toBe(false);
        expect(isGlobeViewMode('3d')).toBe(true);
        expect(isGlobeViewMode('globe')).toBe(true);
    });

    it('highlights the 3D button for both "3d" and legacy "globe" mode values', () => {
        for (const mode of ['3d', 'globe'] as const) {
            const onChange = vi.fn();
            const buttons = renderButtons(mode, onChange);
            expect(buttons).toHaveLength(3);
            expect(buttons.map((b) => b.props.children)).toEqual(['2D', '2.5D', '3D']);
            expect(buttons.map((b) => b.props['aria-pressed'])).toEqual([false, false, true]);

            // 点击已激活的 3D 按钮不触发多余切换回调，防止经典模式重复销毁并重建 Globe3D。
            buttons[2].props.onClick();
            expect(onChange).not.toHaveBeenCalled();

            // 点击非激活模式时发出规范 key。
            buttons[1].props.onClick();
            expect(onChange).toHaveBeenCalledExactlyOnceWith('2.5d');
        }
    });

    it('tracks active state for 2D and 2.5D modes accurately', () => {
        const onChange = vi.fn();
        const buttons2d = renderButtons('2d', onChange);
        expect(buttons2d.map((b) => b.props['aria-pressed'])).toEqual([true, false, false]);
        buttons2d[0].props.onClick();
        expect(onChange).not.toHaveBeenCalled();
        buttons2d[2].props.onClick();
        expect(onChange).toHaveBeenCalledExactlyOnceWith('3d');

        onChange.mockClear();
        const buttons25d = renderButtons('2.5d', onChange);
        expect(buttons25d.map((b) => b.props['aria-pressed'])).toEqual([false, true, false]);
        buttons25d[0].props.onClick();
        expect(onChange).toHaveBeenCalledExactlyOnceWith('2d');
    });
});
