import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchLocalPlaces } from '../../src/components/toolbar/local-places.ts';

const index = readFileSync(new URL('../../public/search/places.json', import.meta.url), 'utf8');

afterEach(() => { vi.unstubAllGlobals(); });

describe('Natural Earth offline city search', () => {
    it('does not transmit input, retries bad data and isolates cached results', async () => {
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 404 }))
            .mockResolvedValueOnce(new Response(JSON.stringify([[0, 'name', 'city', 0, 91, '|city|']])))
            .mockResolvedValueOnce(new Response(index));
        vi.stubGlobal('fetch', fetch);
        const signal = new AbortController().signal;
        expect(await searchLocalPlaces('北京', 0, signal)).toEqual([]);
        expect(await searchLocalPlaces('  ', 8, signal)).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
        await expect(searchLocalPlaces('北京', 8, signal)).rejects.toThrow();
        await expect(searchLocalPlaces('北京', 8, signal)).rejects.toThrow();
        const cities = await searchLocalPlaces('北京市', 8, signal);
        expect(cities[0].name).toBe('北京');
        expect(cities[0].center[0]).toBeCloseTo(116.3942, 4);
        expect(cities[0].center[1]).toBeCloseTo(39.90172, 4);
        cities[0].center[0] = 0;
        expect((await searchLocalPlaces('BEIJING', 1, signal))[0].center[0]).toBeCloseTo(116.3942, 4);
        const london = await searchLocalPlaces('London', 8, signal);
        expect(london.length).toBeGreaterThan(1);
        expect(london[0].center[0]).toBeCloseTo(-0.12, 1);
        expect(new Set(london.map(city => city.id)).size).toBe(london.length);
        expect(await searchLocalPlaces('sao paulo', 1, signal)).toEqual(await searchLocalPlaces('São Paulo', 1, signal));
        expect((await searchLocalPlaces('東京', 1, signal))[0].name).toBe('东京');
        expect(await searchLocalPlaces('not-a-place-2349754982', 99, signal)).toEqual([]);
        expect(await searchLocalPlaces('a', 99, signal)).toHaveLength(8);
        expect(fetch).toHaveBeenCalledTimes(3);
        for (const [url] of fetch.mock.calls) expect(url).toBe('/search/places.json');
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(searchLocalPlaces('北京', 8, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
    });
});
