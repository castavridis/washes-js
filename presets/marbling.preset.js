// Washes preset — "Marbling bath"
// Suminagashi / ebru-style paper marbling on the washes fluid solver. The look
// isn't the palette — it's the *setup*: a closed tray that never drains, drying
// paused so pigment stays mobile on the "water", and clean semi-Lagrangian
// advection so strong comb sweeps don't tear. Then you rake it with stirLine()
// (v2.4) and dry() to develop the granulation + edge rims.
//
// Requires a washes build with stirLine (unreleased, post-2.6.2).

export const MARBLING = {
  // three marbling inks — a cool/warm/earth spread that stays legible when combed
  palette: [
    { name: 'indigo',  color: '#2d3a63', staining: 0.85, granulation: 0.35 },
    { name: 'crimson', color: '#9d2b3a', staining: 0.70, granulation: 0.40 },
    { name: 'ochre',   color: '#c98a2e', staining: 0.55, granulation: 0.55 },
  ],

  settings: {
    paperColor: { r: 0.97, g: 0.94, b: 0.89 }, // warm size/paper
    edgeMode: 'closed',        // tray walls — nothing drains out
    advectionMode: 'semilag',  // clean strong sweeps (no cardinal-cross artifact)
    edgeDarkening: true,       // dark rims when it dries
  },

  // Turn a fresh instance into a marbling bath. Call once after create().
  bath(wc) {
    wc.edgeMode(this.settings.edgeMode)
      .advectionMode(this.settings.advectionMode)
      .edgeDarkening(this.settings.edgeDarkening)
      .rewet()          // soak the whole tray so velocity transports everywhere
      .drying(false);   // never evaporate → pigment stays mobile
    return wc;
  },

  // Float horizontal bands of the three inks — the classic "stone" base to comb.
  layStripes(wc, bands = 9) {
    wc.paintLoad(0.55).waterLoad(1.2);
    for (let b = 0; b < bands; b++) {
      const ny = (b + 0.5) / bands, ink = b % this.palette.length;
      for (let nx = 0.04; nx <= 0.96; nx += 0.045) wc.paint(nx, ny, 0.032, ink, 0.85);
    }
    return wc;
  },

  // A comb pass from (nx0,ny0) to (nx1,ny1): `tines` parallel stirLines,
  // `spacing` apart, perpendicular to the drag. 1 tine = a stylus; fine
  // spacing = nonpareil, wide = get-gel.
  comb(wc, nx0, ny0, nx1, ny1, { tines = 10, spacing = 0.055, strength = 0.6 } = {}) {
    const dx = nx1 - nx0, dy = ny1 - ny0, len = Math.hypot(dx, dy) || 1;
    const perpx = -dy / len, perpy = dx / len;
    const vx = (dx / len) * strength, vy = (dy / len) * strength;
    const half = (tines - 1) / 2, r = Math.max(0.006, spacing * 0.35);
    for (let k = 0; k < tines; k++) {
      const off = (k - half) * spacing;
      wc.stirLine(nx0 + perpx * off, ny0 + perpy * off,
                  nx1 + perpx * off, ny1 + perpy * off, vx, vy, r);
    }
    return wc;
  },

  // Develop the texture and pull the print: dry() settles suspended pigment
  // into the granular, edge-darkened deposited layer.
  develop(wc) { wc.dry(); return wc; },
};

// Usage:
//   import { MARBLING } from './presets/marbling.preset.js';
//   const wc = Washes.create(el, { pigments: MARBLING.palette, paperColor: MARBLING.settings.paperColor });
//   MARBLING.bath(wc);
//   MARBLING.layStripes(wc);
//   MARBLING.comb(wc, 0.5, 0.05, 0.5, 0.95, { tines: 16, spacing: 0.04 }); // vertical nonpareil pass
//   MARBLING.develop(wc);  // dry to bring out granulation + rims
//
