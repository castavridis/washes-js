# Vendored: the dc-runtime's browser dependencies

The template pages boot through ../support.js (dc-runtime), which by default
pulls React, ReactDOM and Babel standalone from unpkg. Each page sets
window.__resources to redirect those URLs here, so the templates work offline
and over file:// like every other demo.

- react.production.min.js — react@18.3.1 UMD (npm, umd/react.production.min.js)
- react-dom.production.min.js — react-dom@18.3.1 UMD
- babel.min.js — @babel/standalone@7.29.0 (transpiles each template's
  data-dc-script at boot)
- react.LICENSE — MIT, © Meta (covers react + react-dom)
- babel.LICENSE — MIT, © Babel contributors

Washes itself is NOT vendored: the fx scripts load ../../engine/dist/
washes.standalone.js — the engine this repo ships.
