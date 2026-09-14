import { describe, expect, it, vi } from 'vitest';
import { createExtensionRegistry, createExtensionLifecycle } from '../../src/packages/extensions/src/index.ts';

/** Construct a registered boundary without creating GPU resources. */
function fixture() {
  const registry = createExtensionRegistry();
  registry.registerPostProcess('test', () => { throw new Error('Factory is not part of this test.'); });
  return createExtensionLifecycle(registry);
}

describe('public extension callback isolation', () => {
  it.each(['sync', 'async'] as const)('stops %s callbacks after five failures and supports reenable', async mode => {
    const life = fixture(), fail = vi.fn(() => { throw new Error('render'); }), report = vi.fn();
    life.onError(report);
    for (let i = 0; i < 6; i++) {
      const result = mode === 'sync' ? life.safeExecute('postProcess:test', fail, 7)
        : await life.safeExecuteAsync('postProcess:test', async () => fail(), 7);
      expect(result).toBe(7);
    }
    expect(fail).toHaveBeenCalledTimes(5); expect(report).toHaveBeenCalledTimes(5);
    expect(life.isDisabled('postProcess:test')).toBe(true);
    expect(await life.reenable('postProcess', 'test')).toBe(true);
    expect(life.safeExecute('postProcess:test', () => 9, 7)).toBe(9);
    expect(life.isDisabled('postProcess:test')).toBe(false);
  });

  it('counts consecutive failures, isolates different keys and listener errors', () => {
    const life = fixture(); life.setMaxConsecutiveErrors(2);
    life.onError(() => { throw new Error('listener'); });
    const fail = () => { throw new Error('render'); };
    life.safeExecute('postProcess:test', fail);
    expect(life.safeExecute('postProcess:test', () => 1)).toBe(1);
    life.safeExecute('postProcess:test', fail);
    expect(life.isDisabled('postProcess:test')).toBe(false);
    life.safeExecute('postProcess:test', fail);
    expect(life.isDisabled('postProcess:test')).toBe(true);
    expect(life.safeExecute('layer:test', () => 2)).toBe(2);
  });

  it.each(['destroy', 'destroyAll', 'reenable'] as const)('ignores obsolete asynchronous failures after %s', async reset => {
    const life = fixture(); life.setMaxConsecutiveErrors(1);
    let reject!: (error: Error) => void;
    const report = vi.fn(); life.onError(report);
    const pending = life.safeExecuteAsync('postProcess:test', () => new Promise<number>((_, no) => { reject = no; }), -1);
    if (reset === 'destroy') life.destroy('postProcess', 'test');
    else if (reset === 'destroyAll') life.destroyAll('postProcess');
    else await life.reenable('postProcess', 'test');
    expect(life.safeExecute('postProcess:test', () => 3)).toBe(3);
    reject(new Error('old generation'));
    expect(await pending).toBe(-1); expect(report).not.toHaveBeenCalled();
    expect(life.isDisabled('postProcess:test')).toBe(false);
  });

  it('does not let an obsolete async success reset the replacement error budget', async () => {
    const life = fixture(); life.setMaxConsecutiveErrors(2);
    let resolve!: (value: number) => void;
    const pending = life.safeExecuteAsync('postProcess:test', () => new Promise<number>(ok => { resolve = ok; }), -1);
    life.destroyAll();
    const fail = () => { throw new Error('new generation'); };
    life.safeExecute('postProcess:test', fail);
    resolve(5); expect(await pending).toBe(-1);
    life.safeExecute('postProcess:test', fail);
    expect(life.isDisabled('postProcess:test')).toBe(true);
  });

  it('clears legacy bare keys on reenable and destruction', async () => {
    const life = fixture(); life.setMaxConsecutiveErrors(1);
    const fail = () => { throw new Error('legacy'); };
    life.safeExecute('test', fail);
    expect(await life.reenable('postProcess', 'test')).toBe(true);
    expect(life.safeExecute('test', () => 1)).toBe(1);
    life.safeExecute('test', fail); life.destroy('postProcess', 'test');
    expect(life.safeExecute('test', () => 2)).toBe(2);
  });

  it('marks disabled before invoking a reentrant error listener', () => {
    const life = fixture(); life.setMaxConsecutiveErrors(1);
    const nested = vi.fn(); life.onError(() => life.safeExecute('postProcess:test', nested));
    life.safeExecute('postProcess:test', () => { throw new Error('render'); });
    expect(nested).not.toHaveBeenCalled();
  });
});
