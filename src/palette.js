export const PALETTE = Object.freeze({
  cyan: '#38bdf8', cyanLight: '#67e8f9', gold: '#f5b841', goldLight: '#fcd34d', coral: '#f45d7e',
  base: '#0f1419', panel: '#171e26', raised: '#212b36', text: '#f1f5f9', muted: '#94a3b8',
});
export function mixColor(r, g, b, a = 255) {
  return (a << 24) | (r << 16) | (g << 8) | b;
}
export const ALT1_COLORS = Object.freeze({
  hlBright: mixColor(56,189,248), hlInner: mixColor(245,184,65), hlDim: mixColor(33,43,54),
  done: mixColor(56,189,248), active: mixColor(245,184,65), missing: mixColor(244,93,126),
  flash: mixColor(103,232,249), flashOk: mixColor(103,232,249), flashWarn: mixColor(245,184,65), text: mixColor(241,245,249),
});
