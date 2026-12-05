/* Washes demos — shared mobile paint-pointer support (v2.6 mobile pass).
 *
 * The lab pages drive the engine themselves (`pointer: false`), which
 * bypasses the engine's own v0.28 palm rejection. This file is the shared
 * replacement for their hand-rolled pointerdown/move/up blocks:
 *
 *   WashesMobile.paintPointer(host, { down, move, up })
 *     — one painting pointer at a time (first touch wins), palm-width
 *       contacts never paint, pointercancel/leave end the stroke, and every
 *       callback gets normalized {nx, ny, press} coordinates.
 *
 *   WashesMobile.pressureFromEvent(e)
 *     — a usable 0..1 press for any pointer. Pen pressure as reported;
 *       real touch force where the device gives one (iOS varies the value,
 *       while "unknown" is pinned at exactly 0.5 by the Pointer Events
 *       spec); otherwise the contact-patch width stands in (Android grows
 *       e.width as the finger flattens); mouse gets the fallback.
 *
 *   WashesMobile.pressMod(press)
 *     — the shared stroke modulation: {strength, radius} multipliers tuned
 *       so the desktop fallback press (0.7) leaves the page's hand-tuned
 *       stroke numbers effectively unchanged (both multipliers ≈ 1.0).
 *
 * UMD-ish: browser global `WashesMobile`, CommonJS export for the tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WashesMobile = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PALM_CONTACT_PX = 40; // contacts wider than this are palms (engine v0.28 value)
  var TOUCH_W_BASE = 8;     // resting fingertip contact width, px
  var TOUCH_W_FULL = 34;    // a hard press, on devices that report the radius
  var FALLBACK_PRESS = 0.7; // what desktop mice have always painted at

  function isCoarse() {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function pressureFromEvent(e, fallback) {
    var fb = (typeof fallback === 'number') ? fallback : FALLBACK_PRESS;
    var p = e.pressure;
    if (e.pointerType === 'pen') return (p > 0) ? clamp01(p) : fb;
    if (e.pointerType === 'touch') {
      // Real force: the spec pins "unknown" at exactly 0.5 while pressed,
      // so any other non-zero value is a measured reading (iOS force touch).
      if (p > 0 && p !== 0.5) return clamp01(p);
      var w = Math.max(e.width || 0, e.height || 0);
      if (w > TOUCH_W_BASE) {
        var t = (w - TOUCH_W_BASE) / (TOUCH_W_FULL - TOUCH_W_BASE);
        return clamp01(0.45 + 0.55 * (t > 1 ? 1 : t));
      }
      return fb;
    }
    return fb; // mouse (0.5 while a button is down, per spec) and unknowns
  }

  function isPalm(e) {
    return e.pointerType === 'touch' &&
      Math.max(e.width || 0, e.height || 0) > PALM_CONTACT_PX;
  }

  function pressMod(press) {
    var p = clamp01((typeof press === 'number') ? press : FALLBACK_PRESS);
    return {
      strength: 0.55 + 0.65 * p, // 1.005 at the 0.7 fallback
      radius: 0.8 + 0.3 * p,     // 1.01 at the 0.7 fallback
    };
  }

  function paintPointer(host, opts) {
    var activeId = null;

    function locate(e) {
      var r = host.getBoundingClientRect();
      return {
        nx: (e.clientX - r.left) / r.width,
        ny: (e.clientY - r.top) / r.height,
        press: pressureFromEvent(e, opts.fallbackPress),
      };
    }
    function onDown(e) {
      if (activeId !== null) return;              // first touch wins
      if (isPalm(e)) return;                      // palms never paint
      if (opts.accept && !opts.accept(e)) return; // page-level gate (e.g. busy)
      activeId = e.pointerId;
      if (host.setPointerCapture) { try { host.setPointerCapture(e.pointerId); } catch (_) {} }
      opts.down(locate(e), e);
    }
    function onMove(e) {
      if (e.pointerId !== activeId) return;
      opts.move(locate(e), e);
    }
    function end(e) {
      if (activeId === null) return;
      if (e && e.pointerId !== undefined && e.pointerId !== activeId) return;
      activeId = null;
      opts.up(e);
    }
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', end);
    host.addEventListener('pointerleave', end);
    host.addEventListener('pointercancel', end);
    return function detach() {
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerup', end);
      host.removeEventListener('pointerleave', end);
      host.removeEventListener('pointercancel', end);
    };
  }

  // tiltGravity — gyroscope gravity: the device's physical tilt as an
  // in-plane gravity vector in page coordinates (x right, y down the
  // screen), ready for the engine's gravityDirection({x, y}).
  //   const t = WashesMobile.tiltGravity(({x, y, mag}) => …);
  //   t.start()  — MUST be called from a user gesture: iOS only grants
  //                DeviceOrientationEvent permission inside one. Resolves
  //                true when events will flow.
  //   t.stop()   — detach.
  // mag is sin(tilt-from-flat): 0 lying flat, 1 held vertical. The x/y
  // approximation (sin gamma, sin beta) is the standard marble-game one;
  // the screen-rotation compensation keeps it honest in landscape.
  function tiltGravity(onTilt) {
    var handler = null;
    function supported() {
      return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
    }
    function listen() {
      handler = function (e) {
        if (e.beta == null || e.gamma == null) return;
        var ax = Math.sin((e.gamma * Math.PI) / 180); // right edge dipped → +x
        var ay = Math.sin((e.beta * Math.PI) / 180);  // top edge raised → +y (down the screen)
        // page coordinates follow the screen, not the device: undo the
        // screen rotation on landscape phones
        var rot = (((typeof screen !== 'undefined' && screen.orientation && screen.orientation.angle) ||
          (typeof window !== 'undefined' && window.orientation) || 0) * Math.PI) / 180;
        var px = ax * Math.cos(rot) + ay * Math.sin(rot);
        var py = -ax * Math.sin(rot) + ay * Math.cos(rot);
        var mag = Math.hypot(px, py);
        if (mag > 1) { px /= mag; py /= mag; mag = 1; }
        onTilt({ x: px, y: py, mag: mag });
      };
      window.addEventListener('deviceorientation', handler);
    }
    return {
      supported: supported,
      start: function () {
        if (!supported()) return Promise.resolve(false);
        var D = window.DeviceOrientationEvent;
        if (typeof D.requestPermission === 'function') {
          // iOS 13+: a permission prompt, valid only inside a user gesture
          return D.requestPermission()
            .then(function (s) { if (s === 'granted') { listen(); return true; } return false; })
            .catch(function () { return false; });
        }
        listen();
        return Promise.resolve(true);
      },
      stop: function () {
        if (handler) { window.removeEventListener('deviceorientation', handler); handler = null; }
      },
    };
  }

  return {
    pressureFromEvent: pressureFromEvent,
    paintPointer: paintPointer,
    tiltGravity: tiltGravity,
    pressMod: pressMod,
    isPalm: isPalm,
    isCoarse: isCoarse,
    PALM_CONTACT_PX: PALM_CONTACT_PX,
    FALLBACK_PRESS: FALLBACK_PRESS,
  };
});
