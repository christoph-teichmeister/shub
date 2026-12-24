/** --duration-base in ms, for Svelte transitions; the token is 0ms under prefers-reduced-motion. */
export const motionMs = (): number => {
  // The CSS minifier rewrites 200ms as .2s, so read the unit too.
  const v = getComputedStyle(document.documentElement).getPropertyValue('--duration-base').trim();
  return (parseFloat(v) || 0) * (v.endsWith('ms') ? 1 : 1000);
};
