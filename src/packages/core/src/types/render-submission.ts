/** One encoding's ownership, handed to the actual queue submitter. @stability experimental */
export interface PostEffectSubmission {
  /** Call after queue.submit; resolves when this encoding's resources can be reused. @returns Completion. */
  submitted(): Promise<void>;
  /** Discard commands that will never be submitted; repeat calls within the lease are harmless. */
  discard(): void;
}
