import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Loader2, MapPin, Search } from 'lucide-react';
import { searchLocalPlaces } from './local-places.ts';
import { createPlaceSearch, moveHighlight, parseSearchInput, type PlacePage, type SearchCandidate } from './place-search.ts';

export type { SearchCandidate } from './place-search.ts';

/** 搜索框由地图提供定位回调，设备尚未就绪时禁用。 */
export interface SearchBoxProps {
    /** 目标为 [经度, 纬度]，缩放提示可省略。 */
    onFlyTo?: (center: [number, number], zoom?: number) => void;
}

/**
 * 地名搜索与坐标定位。输入和选择均保留焦点，列表通过 aria-activedescendant 导航。
 * @param props 地图提供的飞行回调
 * @returns 带搜索状态和候选列表的组合框
 * @example <SearchBox onFlyTo={flyTo} />
 * @stability internal
 */
export function SearchBox({ onFlyTo }: SearchBoxProps = {}): ReactElement {
    const inputId = useId();
    const listId = useId();
    const statusId = useId();
    const activeRef = useRef<HTMLButtonElement>(null);
    const [value, setValue] = useState('');
    const [open, setOpen] = useState(false);
    const [composing, setComposing] = useState(false);
    const [locationError, setLocationError] = useState('');
    const [highlight, setHighlight] = useState(0);
    const [page, setPage] = useState<PlacePage>();
    const [retry, setRetry] = useState(0);
    const endpoint = import.meta.env.VITE_GEOCODER_URL as string | undefined;
    const places = useMemo(() => createPlaceSearch(searchLocalPlaces, endpoint), [endpoint]);

    const disabled = !onFlyTo;
    const query = value.trim();
    const input = useMemo(() => parseSearchInput(query), [query]);
    const expanded = !disabled && !composing && open && input.kind !== 'empty';
    const search = expanded && input.kind === 'place';
    const current = search && page?.query === query ? page : undefined;
    const loading = search && !current;
    const options = input.kind === 'coordinate' ? [input.candidate] : current?.candidates ?? [];
    // ArrowUp 从关闭状态打开时，列表长度可能要等异步检索结束才知道。
    const index = highlight < 0 ? options.length - 1 : Math.min(highlight, options.length - 1);
    const selected = options[index];

    useEffect(() => {
        if (!search) return;
        let live = true;
        void places.search(query).then(result => {
            if (live && result) setPage(result);
        });
        return () => {
            live = false;
            places.cancel();
        };
    }, [places, query, retry, search]);

    useEffect(() => {
        // 切换地图或销毁引擎时不能在下次就绪后自动定位旧搜索。
        if (disabled) {
            setLocationError('');
            setOpen(false);
            setPage(undefined);
            setComposing(false);
        }
    }, [disabled]);

    useEffect(() => {
        if (expanded && selected) activeRef.current?.scrollIntoView({ block: 'nearest' });
    }, [expanded, index, selected]);

    /**
     * 立即终止旧请求，保留输入文本便于重新展开。
     * @returns 无
     * @example closeList()
     */
    function closeList(): void {
        places.cancel();
        setOpen(false);
        setPage(undefined);
        setHighlight(0);
    }

    /**
     * 编辑时立即移除可被 Enter 选中的旧结果。
     * @param text 新的输入原文
     * @returns 无
     * @example edit('南京')
     */
    function edit(text: string): void {
        if (text.trim() !== query) {
            places.cancel();
            setPage(undefined);
            setHighlight(0);
        }
        setLocationError('');
        setValue(text);
        setOpen(true);
    }

    /**
     * 只向已就绪的地图交付当前候选，不把索引持有的元组暴露给调用方。
     * @param candidate 当前地点或坐标
     * @returns 无
     * @example selectCandidate(selected)
     */
    function selectCandidate(candidate: SearchCandidate): void {
        if (!onFlyTo || !expanded) return;
        try {
            onFlyTo([...candidate.center], candidate.zoom);
            setLocationError('');
        } catch (cause) {
            setLocationError(cause instanceof Error ? cause.message : '地图定位失败，请重试');
            return;
        }
        closeList();
        setValue('');
    }

    /**
     * 处理组合框导航，避开中文输入法正在使用的方向键和确认键。
     * @param event 键盘输入
     * @returns 无
     * @example onKeyDown(event)
     */
    function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
        if (disabled || composing || event.nativeEvent.isComposing) return;
        const key = event.key;
        if (key === 'Escape' && expanded) {
            event.preventDefault();
            event.stopPropagation();
            closeList();
            return;
        }
        if (!query) return;
        if (key === 'ArrowDown' || key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
            setHighlight(moveHighlight(key, expanded ? index : -1, options.length));
            return;
        }
        if (key !== 'Enter' || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        if (selected) selectCandidate(selected);
        else if (current?.failed) {
            setPage(undefined);
            setRetry(n => n + 1);
        }
    }

    const message = input.kind === 'invalid' ? '坐标格式或范围有误，请检查经度、纬度及分秒'
        : loading ? '正在搜索…'
        : current?.failed ? (endpoint?.trim() ? '搜索服务不可用，请检查网络。按 Enter 重试' : '离线地名索引不可用，按 Enter 重试')
        : options.length === 0 ? '未找到匹配地点' : '';
    return (
        <div className="relative w-full min-w-[280px] max-w-[400px]">
            <label className="sr-only" htmlFor={inputId}>搜索地点或输入坐标</label>
            <div className="relative">
                <Search aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-[var(--text-muted)] pointer-events-none" />
                <input
                    id={inputId}
                    type="search"
                    role="combobox"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={disabled}
                    aria-expanded={expanded}
                    aria-controls={expanded ? listId : undefined}
                    aria-describedby={expanded || disabled ? statusId : undefined}
                    aria-activedescendant={expanded && selected ? listId + '-' + index : undefined}
                    aria-autocomplete="list"
                    aria-invalid={expanded && input.kind === 'invalid'}
                    placeholder={disabled ? '地图就绪后可搜索' : '搜索地点或输入坐标...'}
                    value={value}
                    onChange={event => edit(event.currentTarget.value)}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={event => { setComposing(false); edit(event.currentTarget.value); }}
                    onFocus={() => setOpen(true)}
                    onClick={() => setOpen(true)}
                    onBlur={closeList}
                    onKeyDown={onKeyDown}
                    className="w-full h-8 pl-9 pr-9 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] text-sm outline-none focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
                />
                {loading && <Loader2 aria-hidden className="absolute right-2.5 top-1/2 -translate-y-1/2 size-4 text-[var(--accent)] animate-spin motion-reduce:animate-none" />}
            </div>
            <div className={expanded ? 'absolute z-50 mt-1 w-full overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] shadow-lg' : 'sr-only'}>
                {expanded && locationError && (
                    <div role="alert" className="px-3 py-2 text-xs text-[var(--text-primary)]">{locationError}</div>
                )}
                <div id={statusId} role="status" aria-live="polite" aria-atomic="true"
                    className={!expanded || !message ? 'sr-only' : current?.failed || input.kind === 'invalid'
                        ? 'px-3 py-2 text-xs text-[var(--error)]' : 'px-3 py-2 text-xs text-[var(--text-secondary)]'}>
                    {disabled ? '地图就绪后可搜索' : expanded ? message || ('共 ' + options.length + ' 个候选，使用方向键选择，按 Enter 定位') : ''}
                </div>
                {expanded && (
                    <div id={listId} role="listbox" aria-label="搜索候选" aria-busy={loading} className="max-h-[300px] overflow-y-auto">
                        {options.map((candidate, i) => (
                            <button
                                key={candidate.id}
                                ref={i === index ? activeRef : undefined}
                                id={listId + '-' + i}
                                type="button"
                                role="option"
                                tabIndex={-1}
                                aria-selected={i === index}
                                onMouseDown={event => event.preventDefault()}
                                onMouseEnter={() => setHighlight(i)}
                                onClick={() => selectCandidate(candidate)}
                                className={'w-full flex items-start gap-2 px-3 py-2 text-left hover:bg-[var(--bg-panel-hover)] ' +
                                    (i === index ? 'bg-[var(--highlight)]' : '')}
                            >
                                <MapPin aria-hidden className="size-4 mt-0.5 text-[var(--accent)] shrink-0" />
                                <span className="min-w-0">
                                    <span className="block text-sm text-[var(--text-primary)] truncate">{candidate.name}</span>
                                    {candidate.region && <span className="block mt-0.5 text-xs text-[var(--text-muted)] truncate">{candidate.region}</span>}
                                </span>
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
