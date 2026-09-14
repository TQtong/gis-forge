/** Device/resource readiness, independent of optional effect readiness. */
export interface DeviceRecoveryStatus {
  /** idle before start; error after exhausted retries; destroyed after owner removal. */
  readonly state: 'idle' | 'initializing' | 'ready' | 'recovering' | 'error' | 'destroyed';
  /** Monotonic resource generation; zero before the first build. */
  readonly generation: number;
  /** Build attempts in the current initialization/recovery cycle, starting at one. */
  readonly attempt: number;
  /** Actual last failure; cleared only by a successful build. */
  readonly reason: string | null;
}
