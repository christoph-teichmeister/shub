// A shared clock that moves every 30 s, for labels like "4m" that only need minute accuracy.
export const clock = $state({ now: Date.now() });
setInterval(() => (clock.now = Date.now()), 30_000);
