    // ============================================================
    // SIM BACKEND SEAM (v1.16 — docs/gpu-migration MIGRATION.md Phase 0,
    // now in production). The de-facto contract the GPU module already
    // exposes (step / stampBrush / uploadState / downloadState /
    // getTextures / destroy) promoted to a real seam inside the lib:
    // the frame loop steps the sim through _simBackend instead of
    // calling simStep directly, so a worker or GPU backend can slot in
    // behind the same interface (backend/sim-backend.d.ts). The CPU
    // adapter is a faithful pass-through over existing code — proven by
    // the harness `backend` pattern (field-identical to direct simStep
    // driving) and the untouched equivalence/render goldens.
    // ============================================================
    function _unpackSimState(state) {
      // v2.6 — dual-shape: the planar N-channel layout marks itself with
      // `channels`; everything else is the original 3-channel interleave,
      // byte-identical.
      const stateCH = state.channels !== undefined ? state.channels : 3;
      if (stateCH !== 3) {
        if (stateCH !== CH)
          throw new Error(
            "washes: state carries " + stateCH + " channels but this instance has " + CH,
          );
        return _unpackSimStateN(state);
      }
      const f = state.fluid,
        p = state.pigment,
        dep = state.deposit;
      let anyMask = false;
      let mx0 = GW, mx1 = -1, my0 = GH, my1 = -1;
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        u[i] = f[i4];
        v[i] = f[i4 + 1];
        pressure[i] = f[i4 + 2];
        wet[i] = f[i4 + 3];
        g[0][i] = p[i4];
        g[1][i] = p[i4 + 1];
        g[2][i] = p[i4 + 2];
        d[0][i] = dep[i4];
        d[1][i] = dep[i4 + 1];
        d[2][i] = dep[i4 + 2];
        mask[i] = dep[i4 + 3];
        if (mask[i] > MASK_THRESHOLD) {
          anyMask = true;
          const x = i % GW,
            y = (i / GW) | 0;
          if (x < mx0) mx0 = x;
          if (x > mx1) mx1 = x;
          if (y < my0) my0 = y;
          if (y > my1) my1 = y;
        }
      }
      // v2.4 — dried glaze bands, when the state carries them and this
      // instance is glazing (loadState switches the mode before unpacking).
      const fbp = state.fixedBase, ftp = state.fixedTop;
      if (fbp && ftp && fBase !== null && _layering === "glaze") {
        for (let i = 0; i < N; i++) {
          const i4 = i * 4;
          fBase[0][i] = fbp[i4]; fBase[1][i] = fbp[i4 + 1]; fBase[2][i] = fbp[i4 + 2];
          fTop[0][i] = ftp[i4]; fTop[1][i] = ftp[i4 + 1]; fTop[2][i] = ftp[i4 + 2];
          fArm[i] = ftp[i4 + 3] > 0.5 ? 1 : 0;
        }
      }
      maskActive = anyMask;
      if (anyMask) {
        maskRectMinX = mx0;
        maskRectMaxX = mx1;
        maskRectMinY = my0;
        maskRectMaxY = my1;
      }
      // Restored content is unknown to the rect tracker — start full and
      // let the next shrink scan tighten to what actually arrived.
      // v2.6.1 — same for the channel-activity list: the snapshot's mass
      // arrived outside the stamp choke points, so re-scan the planes.
      _simCore.recomputeChannelActivity();
      setActiveRectFull();
      markCanvasActive();
    }

    // v2.6 — the planar N-channel unpack (channel k of pigment/deposit at
    // [k·N, (k+1)·N); mask and arm are their own planes).
    function _unpackSimStateN(state) {
      const f = state.fluid;
      for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        u[i] = f[i4];
        v[i] = f[i4 + 1];
        pressure[i] = f[i4 + 2];
        wet[i] = f[i4 + 3];
      }
      for (let k = 0; k < CH; k++) {
        g[k].set(state.pigment.subarray(k * N, (k + 1) * N));
        d[k].set(state.deposit.subarray(k * N, (k + 1) * N));
      }
      mask.set(state.mask);
      let anyMask = false;
      let mx0 = GW, mx1 = -1, my0 = GH, my1 = -1;
      for (let i = 0; i < N; i++) {
        if (mask[i] > MASK_THRESHOLD) {
          anyMask = true;
          const x = i % GW,
            y = (i / GW) | 0;
          if (x < mx0) mx0 = x;
          if (x > mx1) mx1 = x;
          if (y < my0) my0 = y;
          if (y > my1) my1 = y;
        }
      }
      if (state.fixedBase && state.fixedTop && state.arm &&
          fBase !== null && _layering === "glaze") {
        for (let k = 0; k < CH; k++) {
          fBase[k].set(state.fixedBase.subarray(k * N, (k + 1) * N));
          fTop[k].set(state.fixedTop.subarray(k * N, (k + 1) * N));
        }
        fArm.set(state.arm);
      }
      maskActive = anyMask;
      if (anyMask) {
        maskRectMinX = mx0;
        maskRectMaxX = mx1;
        maskRectMinY = my0;
        maskRectMaxY = my1;
      }
      _simCore.recomputeChannelActivity(); // v2.6.1 — see the @1 unpack
      setActiveRectFull();
      markCanvasActive();
    }

    const _simBackend = (function _createCpuBackend() {
      let queued = [];
      let destroyed = false;
      return {
        capabilities: {
          gpu: false,
          zeroCopyRender: false,
          textureBrushes: true,
          ink: true,
          maxStampsPerStep: Infinity,
        },
        step(params) {
          if (destroyed) return;
          if (queued.length) {
            for (let i = 0; i < queued.length; i++) {
              const s = queued[i];
              // brushType 0 (pigment) is the only stamp routed through
              // the seam today; paintAt applies deposit + wet + pressure
              // with the same math the pointer path uses. Other types
              // keep their dedicated verbs until Phase 1.
              if (s.brushType === 0)
                paintAt(s.cx, s.cy, s.radius, s.pigmentIdx, s.strength);
            }
            queued.length = 0;
          }
          simStep(params);
        },
        stampBrush(stamps) {
          if (destroyed || !stamps || !stamps.length) return;
          for (let i = 0; i < stamps.length; i++) queued.push(stamps[i]);
        },
        uploadState(state) {
          if (!destroyed) _unpackSimState(state);
        },
        downloadState(out) {
          if (destroyed) return;
          const s = _packGpuState();
          out.fluid.set(s.fluid);
          out.pigment.set(s.pigment);
          out.deposit.set(s.deposit);
          out.paper.set(s.paper);
          // v2.6 — the planar layout marks itself and carries mask/arm
          if (s.channels !== undefined) out.channels = s.channels;
          if (s.mask && out.mask) out.mask.set(s.mask);
          if (s.arm && out.arm) out.arm.set(s.arm);
          // v2.4 — optional dried glaze bands
          if (s.fixedBase && out.fixedBase) out.fixedBase.set(s.fixedBase);
          if (s.fixedTop && out.fixedTop) out.fixedTop.set(s.fixedTop);
        },
        getTextures() {
          return null;
        },
        destroy() {
          destroyed = true;
          queued.length = 0;
        },
      };
    })();
