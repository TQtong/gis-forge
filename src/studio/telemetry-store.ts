/**
 * @file 实时 WebGPU 引擎遥测状态总线。
 * 由首页预览、在线体验工作台和功能实验室中的真实 MapFull / Globe3D 实例写入渲染指标，
 * 引擎监控台订阅此快照即可实时展示真实 FPS、帧耗时、瓦片数与缓存显存占用。
 */

import type { EngineTelemetrySnapshot, StudioLocale } from './types.ts';

/** 保留的 FPS 历史采样点数，用于引擎监控台折线与柱状预算可视化。 */
const MAX_FPS_HISTORY = 30;

/** 遥测订阅回调函数签名。 */
type TelemetryListener = (snapshot: EngineTelemetrySnapshot) => void;

const listeners = new Set<TelemetryListener>();

let currentSnapshot: EngineTelemetrySnapshot = {
  sourceName: 'GIS-Forge WebGPU',
  sourceNameEn: 'GIS-Forge WebGPU',
  mode: '3d',
  fps: 0,
  frameTimeMs: 0,
  visibleTiles: 0,
  memoryMb: 0,
  layerCount: 0,
  webgpuAvailable: typeof navigator !== 'undefined' && navigator.gpu != null,
  adapterLabel: '检测中…',
  adapterLabelEn: 'Detecting…',
  depthMode: 'Finite Reversed-Z (clear=0.0, greater-equal)',
  fpsHistory: [],
  updatedAt: Date.now(),
};

let adapterProbed = false;

/**
 * 异步探测当前浏览器的真实 WebGPU Adapter 信息并更新监控台摘要。
 * 仅在显式调用时触发，不在模块顶层产生副作用，符合 Tree-Shaking 规范。
 *
 * @returns 探测完成的 Promise
 * @example void probeWebGPUAdapterInfo()
 * @stability internal
 */
export async function probeWebGPUAdapterInfo(): Promise<void> {
  if (adapterProbed) return;
  adapterProbed = true;
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    publishTelemetry({
      webgpuAvailable: false,
      adapterLabel: 'WebGPU 不可用（请启用 Chromium / Edge 硬件加速）',
      adapterLabelEn: 'WebGPU unavailable (enable hardware acceleration in Chromium / Edge)',
    });
    return;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      publishTelemetry({
        webgpuAvailable: false,
        adapterLabel: '未检测到可用 GPU 适配器',
        adapterLabelEn: 'No compatible GPU adapter detected',
      });
      return;
    }
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
    const parts = [info?.vendor, info?.architecture, info?.description]
      .map((s) => s?.trim())
      .filter((s): s is string => Boolean(s));
    const hwLabel = parts.length > 0 ? parts.join(' · ') : 'WebGPU Hardware Adapter';
    publishTelemetry({
      webgpuAvailable: true,
      adapterLabel: hwLabel,
      adapterLabelEn: hwLabel,
    });
  } catch {
    publishTelemetry({
      webgpuAvailable: true,
      adapterLabel: 'WebGPU Adapter Ready',
      adapterLabelEn: 'WebGPU Adapter Ready',
    });
  }
}

/**
 * 发布最新一帧的真实引擎渲染遥测读数。
 * 当 `fps` 变化时自动追加到环形历史序列并通知所有监控台订阅者。
 *
 * @param patch - 本次更新的遥测字段子集
 * @example publishTelemetry({ sourceName: 'MapFull Workbench', fps: 60, frameTimeMs: 16.6, visibleTiles: 18 })
 * @stability internal
 */
export function publishTelemetry(
  patch: Partial<Omit<EngineTelemetrySnapshot, 'fpsHistory' | 'updatedAt' | 'depthMode'>>,
): void {
  const nextFps = patch.fps ?? currentSnapshot.fps;
  const shouldAppend = patch.fps !== undefined && patch.fps > 0;
  const nextHistory = shouldAppend
    ? [...currentSnapshot.fpsHistory, nextFps].slice(-MAX_FPS_HISTORY)
    : currentSnapshot.fpsHistory;

  currentSnapshot = {
    ...currentSnapshot,
    ...patch,
    fpsHistory: nextHistory,
    updatedAt: Date.now(),
  };

  for (const listener of listeners) {
    listener(currentSnapshot);
  }
}

/**
 * 获取当前最新的引擎遥测快照（同步只读）。
 *
 * @returns 当前遥测快照
 * @example const snap = getTelemetrySnapshot()
 * @stability internal
 */
export function getTelemetrySnapshot(): EngineTelemetrySnapshot {
  return currentSnapshot;
}

/**
 * 订阅实时引擎遥测更新。
 *
 * @param listener - 快照变更回调
 * @returns 取消订阅清理函数
 * @example const off = subscribeTelemetry(setStats)
 * @stability internal
 */
export function subscribeTelemetry(listener: TelemetryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 按当前界面语言返回本地化的 WebGPU 适配器摘要文本。
 *
 * @param snapshot - 当前遥测快照
 * @param locale - 目标界面语言
 * @returns 适配当前语言的适配器状态文本
 * @example formatTelemetryAdapterLabel(snapshot, 'en')
 * @stability internal
 */
export function formatTelemetryAdapterLabel(
  snapshot: EngineTelemetrySnapshot,
  locale: StudioLocale,
): string {
  if (locale === 'en') {
    return snapshot.adapterLabelEn ?? snapshot.adapterLabel;
  }
  return snapshot.adapterLabel;
}

/**
 * 按当前界面语言返回本地化的遥测数据来源名称。
 *
 * @param snapshot - 当前遥测快照
 * @param locale - 目标界面语言
 * @returns 适配当前语言的来源名称
 * @example formatTelemetrySourceName(snapshot, 'en')
 * @stability internal
 */
export function formatTelemetrySourceName(
  snapshot: EngineTelemetrySnapshot,
  locale: StudioLocale,
): string {
  if (locale === 'en') {
    return snapshot.sourceNameEn ?? snapshot.sourceName;
  }
  return snapshot.sourceName;
}
