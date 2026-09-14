/** L3 deterministic simulation time; Date objects are confined to caller boundaries. */
import { GeoForgeError, GeoForgeErrorCode } from '../../core/src/infra/errors.ts';

/** ECMAScript TimeClip limit, in milliseconds from 1970-01-01 UTC. */
const DATE_LIMIT_MS = 8.64e15;
/** Conversion between the frame scheduler's seconds and UTC milliseconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** One instance's continuous simulation clock. @stability experimental */
export interface SimulationClock {
  /** Current UTC milliseconds, retaining fractional milliseconds during continuous advancement. */
  readonly timeMs: number;
  /** Nonnegative time scale; zero pauses simulation while rendering can continue. */
  readonly multiplier: number;
  /** Monotonic version for explicit time jumps; continuous advancement does not change it. */
  readonly revision: number;
  /**
   * Set an explicit UTC timestamp atomically.
   * @param timeMs Finite milliseconds within the JavaScript Date range.
   * @returns True only when the timestamp changed.
   * @example clock.setTime(Date.UTC(2026, 5, 21, 4));
   */
  setTime(timeMs: number): boolean;
  /**
   * Change the nonnegative rate without changing time or invalidating history.
   * @param multiplier Zero pauses; one follows scheduler time.
   * @returns No value.
   * @example clock.setMultiplier(60);
   */
  setMultiplier(multiplier: number): void;
  /**
   * Advance by a validated scheduler interval without allocating a Date.
   * @param deltaTimeSeconds Finite nonnegative wall-time interval, in seconds.
   * @returns Updated UTC milliseconds; failure preserves all state.
   * @example clock.advance(1 / 60);
   */
  advance(deltaTimeSeconds: number): number;
}

/**
 * Validate time before changing any state, including overflow from a large rate.
 * @param value Proposed UTC milliseconds.
 * @returns No value; throws a structured configuration error on invalid input.
 * @example validateTime(0);
 */
function validateTime(value: number): void {
  if (!Number.isFinite(value) || Math.abs(value) > DATE_LIMIT_MS) throw new GeoForgeError(
    GeoForgeErrorCode.INVALID_SIMULATION_TIME, 'Simulation time must be within the finite JavaScript Date range.', { value });
}

/**
 * Read a Date's internal value without borrowing its mutable object or overridable methods.
 * @param date A valid Date, including Dates from another browser realm.
 * @returns UTC milliseconds; invalid inputs throw before changing a clock.
 * @stability experimental
 * @example readSimulationDate(new Date('2026-06-21T04:00:00Z'));
 */
export function readSimulationDate(date: Date): number {
  let value: number;
  try { value = Date.prototype.getTime.call(date); }
  catch (cause) { throw new GeoForgeError(GeoForgeErrorCode.INVALID_SIMULATION_TIME,
    'Simulation date must be a Date object.', undefined, cause instanceof Error ? cause : undefined); }
  validateTime(value);
  return value;
}

/**
 * Validate rates and scheduler intervals before they can poison a shared frame.
 * @param value Nonnegative scalar.
 * @param field Error-context field name.
 * @returns No value.
 * @example validateNonnegative(0, 'multiplier');
 */
function validateNonnegative(value: number, field: string): void {
  if (!Number.isFinite(value) || value < 0) throw new GeoForgeError(
    GeoForgeErrorCode.INVALID_SIMULATION_TIME, `${field} must be finite and nonnegative.`, { value, field });
}

/**
 * Create a per-scene timestamp clock with compensated fractional accumulation.
 * @param initialTimeMs Initial UTC milliseconds; defaults to the current system time.
 * @param initialMultiplier Initial nonnegative rate; defaults to real time.
 * @returns A reusable clock with no per-frame object allocation.
 * @stability experimental
 * @example const clock = createSimulationClock(Date.UTC(2026, 5, 21, 4), 0);
 */
export function createSimulationClock(initialTimeMs = Date.now(), initialMultiplier = 1): SimulationClock {
  validateTime(initialTimeMs); validateNonnegative(initialMultiplier, 'multiplier');
  let time = initialTimeMs, rate = initialMultiplier, revision = 0, remainder = 0;
  return {
    get timeMs(): number { return time; },
    get multiplier(): number { return rate; },
    get revision(): number { return revision; },
    setTime(next): boolean {
      validateTime(next);
      if (next === time) return false;
      time = next; remainder = 0; revision++;
      return true;
    },
    setMultiplier(next): void { validateNonnegative(next, 'multiplier'); rate = next; },
    advance(deltaTimeSeconds): number {
      validateNonnegative(deltaTimeSeconds, 'deltaTimeSeconds');
      if (rate === 0 || deltaTimeSeconds === 0) return time;
      const deltaMs = deltaTimeSeconds * rate * MILLISECONDS_PER_SECOND;
      // Kahan accumulation preserves submillisecond steps next to a large UTC epoch.
      // Validate the candidate before publishing either time or the compensation term.
      const corrected = deltaMs - remainder, next = time + corrected;
      validateTime(next);
      remainder = (next - time) - corrected; time = next;
      return time;
    },
  };
}
