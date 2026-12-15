/** 每帧所有统一地表的首次构建与过期网格重建共享的上限。 */
export const MESH_BUDGET = 6;

/**
 * 每张地图独占一份预算。图层在 onUpdate 登记需求，首个 encode 按轮次分配。
 * 只以渲染通道识别同帧，允许宿主连续复用相机快照。
 * @example const budget = new TerrainMeshBudget(); budget.request(raster, 3);
 * @stability internal
 */
export class TerrainMeshBudget {
  private readonly rotation = new Set<object>();
  private readonly requests = new Map<object, number>();
  private readonly grants = new Map<object, number>();
  private pass: GPURenderPassEncoder | null = null;

  /**
   * 上报当前可见、待处理的不同网格数。
   * @param owner 该地图内稳定的栅格图层对象。
   * @param count 新建及过期待重建的网格数，零表示无需预算。
   * @returns 更新需求，保留仍有工作图层的轮转顺序。
   * @example budget.request(layer, 2)
   * @stability internal
   */
  request(owner: object, count: number): void {
    if (!Number.isSafeInteger(count) || count < 1) { this.release(owner); return; }
    this.rotation.add(owner);
    this.requests.set(owner, Math.min(count, MESH_BUDGET));
  }

  /**
   * 领取一次当前绘制通道的配额，重复领取返回零。
   * @param pass 当前帧的场景通道。
   * @param owner 已登记需求的图层。
   * @returns 可执行的网格数，范围 [0, 6]。
   * @example const count = budget.take(pass, layer)
   * @stability internal
   */
  take(pass: GPURenderPassEncoder, owner: object): number {
    if (this.pass !== pass) {
      this.pass = pass;
      this.grants.clear();
      let remaining = MESH_BUDGET;
      // Set 迭代器会继续遍历重新插入到末尾的图层。每次只分一块，
      // 若本帧未轮完，下一帧将从本次未获配额的图层继续。
      for (const next of this.rotation) {
        if (!remaining) { break; }
        const demand = this.requests.get(next) ?? 0;
        this.rotation.delete(next);
        if (demand === 0) { continue; }
        this.grants.set(next, (this.grants.get(next) ?? 0) + 1);
        remaining--;
        if (demand > 1) {
          this.requests.set(next, demand - 1);
          this.rotation.add(next);
        }
      }
      this.requests.clear();
    }
    const granted = this.grants.get(owner) ?? 0;
    this.grants.delete(owner);
    return granted;
  }

  /**
   * 移除不再参与本地图绘制的图层，避免保留其 GPU 资源引用。
   * @param owner 已移除或无待处理项的图层。
   * @returns 从需求、授权和轮转队列同时删除。
   * @example budget.release(layer)
   * @stability internal
   */
  release(owner: object): void {
    this.rotation.delete(owner);
    this.requests.delete(owner);
    this.grants.delete(owner);
  }
}
