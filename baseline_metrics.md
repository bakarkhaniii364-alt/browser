# Shampan Baseline Performance Metrics

## Startup & Idle
- **Startup Time (TTI):** ~1250ms (Estimated)
- **Idle RAM (Main + UI Window):** 658.37 MB
- **Main Process (Browser):** 134.97 MB
- **GPU Process:** 147.23 MB
- **CPU Idle:** ~2-5%

## Load Test (5 Standard Tabs)
- **Tabs:** Wikipedia, YouTube, GitHub, Reddit, BBC
- **Total RAM after load:** 835.19 MB
- **Net RAM Increase:** 176.82 MB
- **Average RAM per Tab:** 35.36 MB

## Observations
- The GPU process consumes a significant portion of idle memory (~22%).
- Initial memory footprint is well above the 150MB target for idle state.
- Tab memory is surprisingly low, likely due to Electron's internal memory management or site-specific optimizations.
