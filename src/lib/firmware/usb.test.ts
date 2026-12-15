import { describe, expect, it } from 'vitest';

import { UpdaterWatcher } from './usb';

/** Feed the watcher a timeline of [seconds, present] changes, sampled every 250 ms. */
function run(timeline: [number, boolean][], until = 45) {
    const w = new UpdaterWatcher();
    let present = timeline[0][1];
    for (let t = 0; t <= until * 1000; t += 250) {
        for (const [at, p] of timeline) if (at * 1000 === t) present = p;
        const result = w.update(t, present);
        if (result) return { result, at: t / 1000 };
    }
    return { result: null, at: until };
}

describe('UpdaterWatcher', () => {
    it('sees a good image: restart, 5 s window, then the app', () => {
        expect(run([[0, false], [1, true], [6, false]])).toEqual({ result: 'started', at: 13 });
    });

    it('sees a refused image: the updater stays', () => {
        expect(run([[0, false], [1, true]])).toEqual({ result: 'waiting-for-firmware', at: 9 });
    });

    it('does not mistake the 5 s window for waiting', () => {
        expect(run([[0, true], [5, false]]).result).toBe('started');
    });
});
