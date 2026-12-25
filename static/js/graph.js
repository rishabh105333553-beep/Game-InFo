(() => {
  const graphModal = document.getElementById("graphModal");
  const closeGraphBtn = document.getElementById("closeGraphBtn");
  const resetZoomBtn = document.getElementById("resetZoomBtn");
  const seriesToggles = document.getElementById("seriesToggles");

  // Precision Ruler Elements
  const rulerPrevBtn = document.getElementById("rulerPrevBtn");
  const rulerNextBtn = document.getElementById("rulerNextBtn");
  const rulerReadout = document.getElementById("rulerReadout");
  const rulerPresets = document.getElementById("rulerPresets");
  const rulerTrack = document.getElementById("rulerTrack");
  const rulerTicks = document.getElementById("rulerTicks");
  const rulerLabels = document.getElementById("rulerLabels");
  const rulerBracket = document.getElementById("rulerBracket");

  let latestSeries = null;
  let currentTab = "all";
  let bigChart = null;
  let selectedSeries = {};
  let lastTooltipKey = "";
  let lastTooltipHtml = "";

  // Shared two-way zoom state + exact chunk bounds (zero +0:01 drift)
  let elapsedSecs = [];
  let totalDurationSec = 0;
  let zoomStartPct = 0;
  let zoomEndPct = 100;
  let activePresetMin = 0; // 0 = Full, 5/10/15/20/30 = exact chunk preset, null = manual zoom
  let chunkStartSec = 0;
  let chunkEndSec = 0;
  let isProgrammaticZoom = false;
  let zoomRafPending = false;

  // Unified Colour Map — exact match across Toggle Pill, Graph Line, and Hover Tooltip
  const SERIES_COLORS = {
    "FPS": "#38bdf8",
    "1% Low": "#a855f7",
    "Frametime (ms)": "#f59e0b",
    "CPU Package (°C)": "#f97316",
    "GPU Temp (°C)": "#22c55e",
    "GPU Hot Spot (°C)": "#ef4444",
    "GPU Clock (MHz)": "#06b6d4",
    "GPU Power (W)": "#10b981",
    "CPU Power (W)": "#fb7185",
    "GPU Load (%)": "#60a5fa",
    "CPU Usage (%)": "#e879f9"
  };

  // 3 Rectangular Boxes (2-row stacked layout, no box headings)
  const METRIC_GROUPS = [
    {
      id: "fps",
      title: "FPS & Frametime",
      rows: [
        ["FPS", "1% Low"],
        ["Frametime (ms)"]
      ],
      names: ["FPS", "1% Low", "Frametime (ms)"]
    },
    {
      id: "thermals",
      title: "Thermals & Clock",
      rows: [
        ["CPU Package (°C)", "GPU Temp (°C)"],
        ["GPU Hot Spot (°C)", "GPU Clock (MHz)"]
      ],
      names: ["CPU Package (°C)", "GPU Temp (°C)", "GPU Hot Spot (°C)", "GPU Clock (MHz)"]
    },
    {
      id: "power",
      title: "Power & Usage",
      rows: [
        ["GPU Power (W)", "CPU Power (W)"],
        ["GPU Load (%)", "CPU Usage (%)"]
      ],
      names: ["GPU Power (W)", "CPU Power (W)", "GPU Load (%)", "CPU Usage (%)"]
    }
  ];

  function hexToRgba(hex, alpha) {
    const h = hex.replace("#", "");
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function parseTimeToSeconds(str) {
    if (!str) return null;
    const parts = String(str).trim().split(":").map(Number);
    if (parts.some(Number.isNaN)) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0];
  }

  function formatClock(sec) {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(rem).padStart(2, "0");
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function buildElapsedTimeline(timeArr) {
    if (!timeArr || !timeArr.length) {
      elapsedSecs = [0];
      totalDurationSec = 0;
      chunkStartSec = 0;
      chunkEndSec = 0;
      return;
    }
    const raw = timeArr.map(parseTimeToSeconds);
    const valid = raw.filter(v => v !== null);
    if (valid.length < 2) {
      elapsedSecs = timeArr.map((_, i) => i * 2);
      totalDurationSec = elapsedSecs[elapsedSecs.length - 1] || 0;
      chunkStartSec = 0;
      chunkEndSec = totalDurationSec;
      return;
    }
    const first = raw[0] ?? valid[0];
    let dayOffset = 0;
    let prev = first;
    elapsedSecs = raw.map((val, i) => {
      if (val === null) return i > 0 ? elapsedSecs[i - 1] : 0;
      if (val + dayOffset < prev - 3600) dayOffset += 86400;
      prev = val + dayOffset;
      return Math.max(0, prev - first);
    });
    totalDurationSec = elapsedSecs[elapsedSecs.length - 1] || 0;
    if (totalDurationSec <= 0) {
      elapsedSecs = timeArr.map((_, i) => i * 2);
      totalDurationSec = elapsedSecs[elapsedSecs.length - 1] || 1;
    }
    chunkStartSec = 0;
    chunkEndSec = totalDurationSec;
  }

  function pctToSec(pct) {
    if (!elapsedSecs.length) return 0;
    const idx = Math.min(elapsedSecs.length - 1, Math.max(0, Math.round((pct / 100) * (elapsedSecs.length - 1))));
    return elapsedSecs[idx];
  }

  function secToPct(targetSec) {
    if (!elapsedSecs.length || totalDurationSec <= 0) return 0;
    if (targetSec <= 0) return 0;
    if (targetSec >= totalDurationSec) return 100;

    let lo = 0, hi = elapsedSecs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (elapsedSecs[mid] < targetSec) lo = mid + 1;
      else hi = mid;
    }
    let best = lo;
    if (lo > 0 && Math.abs(elapsedSecs[lo - 1] - targetSec) < Math.abs(elapsedSecs[lo] - targetSec)) {
      best = lo - 1;
    }
    return (best / Math.max(1, elapsedSecs.length - 1)) * 100;
  }

  // ==================== PRECISION RULER RAIL ====================
  function renderRulerTicks() {
    rulerTicks.innerHTML = "";
    rulerLabels.innerHTML = "";
    if (totalDurationSec <= 0) return;

    const candidates = [60, 120, 300, 600, 900, 1800];
    let majorStep = 300;
    for (const c of candidates) {
      if (totalDurationSec / c <= 9) { majorStep = c; break; }
    }
    const minorStep = majorStep / 5;

    let ticksHtml = "";
    let labelsHtml = "";
    for (let t = 0; t <= totalDurationSec + 0.01; t += minorStep) {
      const pct = Math.min(100, (t / totalDurationSec) * 100);
      const isMajor = Math.abs(t % majorStep) < 0.5 || Math.abs((t % majorStep) - majorStep) < 0.5;
      ticksHtml += `<span class="ruler-tick ${isMajor ? "major" : "minor"}" style="left:${pct.toFixed(2)}%;"></span>`;
      if (isMajor && pct < 94) {
        const edgeCls = pct < 2 ? "edge-left" : "";
        labelsHtml += `<span class="ruler-label ${edgeCls}" style="left:${pct.toFixed(2)}%;">${formatClock(t)}</span>`;
      }
    }
    labelsHtml += `<span class="ruler-label edge-right" style="left:100%;">${formatClock(totalDurationSec)}</span>`;

    rulerTicks.innerHTML = ticksHtml;
    rulerLabels.innerHTML = labelsHtml;
  }

  function updateRulerUI() {
    const useExactChunk = activePresetMin > 0 && totalDurationSec > 0;
    const dispStartSec = useExactChunk ? chunkStartSec : pctToSec(zoomStartPct);
    const dispEndSec = useExactChunk ? chunkEndSec : pctToSec(zoomEndPct);

    const visualStart = useExactChunk
      ? Math.max(0, Math.min(100, (chunkStartSec / totalDurationSec) * 100))
      : Math.max(0, Math.min(100, zoomStartPct));
    const visualEnd = useExactChunk
      ? Math.max(visualStart + 0.5, Math.min(100, (chunkEndSec / totalDurationSec) * 100))
      : Math.max(visualStart + 0.5, Math.min(100, zoomEndPct));

    rulerBracket.style.left = `${visualStart}%`;
    rulerBracket.style.width = `${Math.max(1.5, visualEnd - visualStart)}%`;

    rulerReadout.innerHTML = `${formatClock(dispStartSec)} — ${formatClock(dispEndSec)} <span class="dim">/ ${formatClock(totalDurationSec)}</span>`;

    const isFull = (activePresetMin === 0) || (visualStart <= 0.1 && visualEnd >= 99.9);
    rulerPrevBtn.disabled = isFull || (useExactChunk ? chunkStartSec <= 0 : zoomStartPct <= 0.1);
    rulerNextBtn.disabled = isFull || (useExactChunk ? chunkEndSec >= totalDurationSec : zoomEndPct >= 99.9);

    rulerPresets.querySelectorAll(".preset-btn").forEach(btn => {
      const m = Number(btn.dataset.min);
      const isMatch = (activePresetMin === m) || (m === 0 && isFull && activePresetMin === 0);
      btn.classList.toggle("active", isMatch);
    });
  }

  function dispatchChartZoom() {
    if (!bigChart || zoomRafPending) return;
    zoomRafPending = true;
    requestAnimationFrame(() => {
      zoomRafPending = false;
      isProgrammaticZoom = true;
      bigChart.dispatchAction({
        type: "dataZoom",
        dataZoomIndex: 0,
        start: zoomStartPct,
        end: zoomEndPct
      });
      setTimeout(() => { isProgrammaticZoom = false; }, 30);
    });
  }

  function applyExactChunk(startSec, endSec, presetMin) {
    chunkStartSec = Math.max(0, startSec);
    chunkEndSec = Math.min(totalDurationSec, endSec);
    activePresetMin = presetMin;
    zoomStartPct = secToPct(chunkStartSec);
    zoomEndPct = secToPct(chunkEndSec);
    updateRulerUI();
    dispatchChartZoom();
  }

  function applyFreeZoom(startPct, endPct, presetMin = null) {
    zoomStartPct = Math.max(0, Math.min(99.2, startPct));
    zoomEndPct = Math.max(zoomStartPct + 0.8, Math.min(100, endPct));
    activePresetMin = presetMin;
    chunkStartSec = pctToSec(zoomStartPct);
    chunkEndSec = pctToSec(zoomEndPct);
    updateRulerUI();
    dispatchChartZoom();
  }

  function selectTimeWindowMinutes(minutes) {
    if (!latestSeries || totalDurationSec <= 0) return;
    if (minutes === 0) {
      applyExactChunk(0, totalDurationSec, 0);
      return;
    }
    const winSec = minutes * 60;
    if (winSec >= totalDurationSec) {
      applyExactChunk(0, totalDurationSec, minutes);
      return;
    }

    // Start at 00:00 if coming from Full; otherwise snap cleanly to the nearest chunk boundary
    const anchorSec = (activePresetMin === 0) ? 0 : chunkStartSec;
    let snappedStart = Math.floor(anchorSec / winSec) * winSec;
    if (snappedStart >= totalDurationSec) {
      snappedStart = Math.floor((totalDurationSec - 1) / winSec) * winSec;
    }
    applyExactChunk(snappedStart, Math.min(totalDurationSec, snappedStart + winSec), minutes);
  }

  function stepTimeline(direction) {
    if (!latestSeries || totalDurationSec <= 0) return;

    // Exact chunked stepping (0-5 -> 5-10 -> 10-15 -> 15-17:41, and cleanly back to 10-15)
    if (activePresetMin > 0) {
      const winSec = activePresetMin * 60;
      if (winSec >= totalDurationSec) return;

      const nextStart = chunkStartSec + direction * winSec;
      if (direction > 0 && nextStart >= totalDurationSec) return;
      if (direction < 0 && chunkStartSec <= 0) return;

      const clampedStart = Math.max(0, nextStart);
      const clampedEnd = Math.min(totalDurationSec, clampedStart + winSec);
      applyExactChunk(clampedStart, clampedEnd, activePresetMin);
      return;
    }

    // Manual zoom mode stepping (when zoomed via scroll wheel or handle resize)
    if (activePresetMin === 0) return;
    const curStartSec = pctToSec(zoomStartPct);
    const curEndSec = pctToSec(zoomEndPct);
    const winSec = Math.max(10, curEndSec - curStartSec);
    if (winSec >= totalDurationSec - 1) return;

    let nextStart = curStartSec + direction * winSec;
    let nextEnd = nextStart + winSec;
    if (nextStart < 0) {
      nextStart = 0;
      nextEnd = Math.min(totalDurationSec, winSec);
    } else if (nextEnd > totalDurationSec) {
      nextEnd = totalDurationSec;
      nextStart = Math.max(0, totalDurationSec - winSec);
    }
    applyFreeZoom(secToPct(nextStart), secToPct(nextEnd), null);
  }

  rulerPresets.querySelectorAll(".preset-btn").forEach(btn => {
    btn.addEventListener("click", () => selectTimeWindowMinutes(Number(btn.dataset.min)));
  });
  rulerPrevBtn.addEventListener("click", () => stepTimeline(-1));
  rulerNextBtn.addEventListener("click", () => stepTimeline(1));

  rulerTrack.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (activePresetMin === 0) return;
    stepTimeline((e.deltaY > 0 || e.deltaX > 0) ? 1 : -1);
  }, { passive: false });

  // Drag bracket, resize edges, or click ruler to jump to chunk
  let dragMode = null;
  let dragStartX = 0;
  let dragInitStart = 0;
  let dragInitEnd = 100;

  rulerTrack.addEventListener("mousedown", (e) => {
    if (!latestSeries || totalDurationSec <= 0) return;
    const rect = rulerTrack.getBoundingClientRect();
    const handle = e.target.closest(".ruler-handle");

    if (handle) {
      dragMode = handle.dataset.handle;
      dragStartX = e.clientX;
      dragInitStart = zoomStartPct;
      dragInitEnd = zoomEndPct;
    } else if (e.target === rulerBracket || rulerBracket.contains(e.target)) {
      dragMode = "move";
      dragStartX = e.clientX;
      dragInitStart = zoomStartPct;
      dragInitEnd = zoomEndPct;
    } else {
      const clickPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
      if (activePresetMin > 0) {
        // Click on rail in preset mode snaps cleanly to that chunk
        const winSec = activePresetMin * 60;
        const clickSec = (clickPct / 100) * totalDurationSec;
        const snappedStart = Math.floor(clickSec / winSec) * winSec;
        applyExactChunk(snappedStart, Math.min(totalDurationSec, snappedStart + winSec), activePresetMin);
      } else {
        const span = zoomEndPct - zoomStartPct;
        if (span >= 99.5) return;
        let ns = clickPct - span / 2;
        let ne = ns + span;
        if (ns < 0) { ns = 0; ne = span; }
        if (ne > 100) { ne = 100; ns = 100 - span; }
        applyFreeZoom(ns, ne, null);
        dragMode = "move";
        dragStartX = e.clientX;
        dragInitStart = ns;
        dragInitEnd = ne;
      }
    }
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragMode) return;
    const rect = rulerTrack.getBoundingClientRect();
    const deltaPct = ((e.clientX - dragStartX) / rect.width) * 100;

    if (dragMode === "move") {
      const span = dragInitEnd - dragInitStart;
      const ns = Math.max(0, Math.min(100 - span, dragInitStart + deltaPct));
      applyFreeZoom(ns, ns + span, null);
    } else if (dragMode === "left") {
      const ns = Math.max(0, Math.min(dragInitEnd - 1.5, dragInitStart + deltaPct));
      applyFreeZoom(ns, dragInitEnd, null);
    } else if (dragMode === "right") {
      const ne = Math.min(100, Math.max(dragInitStart + 1.5, dragInitEnd + deltaPct));
      applyFreeZoom(dragInitStart, ne, null);
    }
  });

  window.addEventListener("mouseup", () => { dragMode = null; });

  // ==================== ECHARTS CONFIG & RENDERING ====================
  function makeSeries(name, data, width, extra = {}) {
    const color = SERIES_COLORS[name] || "#38bdf8";
    const seriesObj = {
      name,
      type: "line",
      data,
      color,
      symbol: "none",
      showSymbol: false,
      sampling: "lttb",
      emphasis: { disabled: true },
      itemStyle: { color },
      lineStyle: {
        color,
        width,
        ...(extra.lineType ? { type: extra.lineType } : {})
      },
      ...(extra.xAxisIndex !== undefined ? { xAxisIndex: extra.xAxisIndex } : {}),
      ...(extra.yAxisIndex !== undefined ? { yAxisIndex: extra.yAxisIndex } : {})
    };

    if (extra.areaAlpha) {
      seriesObj.areaStyle = {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: hexToRgba(color, extra.areaAlpha) },
          { offset: 1, color: hexToRgba(color, 0.0) }
        ])
      };
    }
    return seriesObj;
  }

  function buildTooltipConfig() {
    return {
      trigger: "axis",
      confine: true,
      transitionDuration: 0,
      extraCssText: "pointer-events: none; will-change: transform; box-shadow: 0 12px 32px rgba(0,0,0,0.6), 0 0 18px rgba(168,85,247,0.22);",
      axisPointer: {
        type: "line",
        animation: false,
        lineStyle: { color: "rgba(255, 255, 255, 0.92)", width: 1.2, type: "solid" }
      },
      backgroundColor: "rgba(11, 14, 20, 0.96)",
      borderColor: "rgba(168, 85, 247, 0.75)",
      borderWidth: 1,
      padding: [10, 14],
      formatter: (params) => {
        if (!params || !params.length) return "";
        const key = `${params[0].dataIndex}_${params.length}_${currentTab}`;
        if (key === lastTooltipKey) return lastTooltipHtml;

        const time = params[0].axisValue;
        const byName = Object.create(null);
        for (let i = 0; i < params.length; i++) byName[params[i].seriesName] = params[i];

        const activeSegments = [];
        for (let g = 0; g < METRIC_GROUPS.length; g++) {
          const group = METRIC_GROUPS[g];
          const items = [];
          for (let n = 0; n < group.names.length; n++) {
            const p = byName[group.names[n]];
            if (p) items.push(p);
          }
          if (items.length) activeSegments.push({ title: group.title, items });
        }

        const colCount = activeSegments.length;
        let segmentsHtml = "";
        for (let idx = 0; idx < colCount; idx++) {
          const seg = activeSegments[idx];
          const borderLeft = idx > 0 ? "border-left: 1px solid #232a38; padding-left: 14px;" : "";
          let rows = "";
          for (let r = 0; r < seg.items.length; r++) {
            const p = seg.items[r];
            const col = SERIES_COLORS[p.seriesName] || p.color;
            const val = (p.value === null || p.value === undefined) ? "—" : p.value;
            rows += `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:2px 0;"><span style="display:inline-flex;align-items:center;gap:7px;color:#cbd5e1;font-size:12.5px;"><span style="width:8px;height:8px;border-radius:50%;background:${col};box-shadow:0 0 6px ${col};display:inline-block;"></span>${p.seriesName}</span><span style="color:#ffffff;font-family:'JetBrains Mono',monospace;font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;">${val}</span></div>`;
          }
          segmentsHtml += `<div style="min-width:185px;${borderLeft}"><div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#94a3b8;margin-bottom:5px;">${seg.title}</div>${rows}</div>`;
        }

        lastTooltipKey = key;
        lastTooltipHtml = `<div style="font-size:13px;font-weight:700;color:#38bdf8;margin-bottom:8px;padding-bottom:5px;border-bottom:1px solid #232a38;">Time: ${time}</div><div style="display:grid;grid-template-columns:repeat(${colCount}, auto);gap:14px;">${segmentsHtml}</div>`;
        return lastTooltipHtml;
      }
    };
  }

  function buildChipHtml(name) {
    const isOn = selectedSeries[name] !== false;
    const c = SERIES_COLORS[name] || "#38bdf8";
    const styleVars = `--pill-color:${c};--pill-border:${hexToRgba(c, 0.58)};--pill-bg:${hexToRgba(c, 0.1)};--pill-glow:${hexToRgba(c, 0.3)};--pill-glow-strong:${hexToRgba(c, 0.55)};--pill-inner:${hexToRgba(c, 0.12)};`;
    return `
      <button type="button" class="toggle-pill ${isOn ? "" : "off"}" data-series="${name}" style="${styleVars}">
        <span class="dot"></span>${name}
      </button>
    `;
  }

  function renderTogglePills(seriesList, tab) {
    seriesList.forEach(item => {
      if (!(item.name in selectedSeries)) selectedSeries[item.name] = true;
    });

    if (tab === "all") {
      // 3 heading-less 2-row bento boxes on left + Select All / Clear All stacked on top right
      const groupsHtml = METRIC_GROUPS.map(g => `
        <div class="toggle-bento-box">
          ${g.rows.map(row => `<div class="toggle-row">${row.map(buildChipHtml).join("")}</div>`).join("")}
        </div>
      `).join("");

      seriesToggles.innerHTML = `
        ${groupsHtml}
        <div class="toggle-bento-box actions-right">
          <button type="button" id="selectAllBtn" class="toggle-action select-btn">Select All</button>
          <button type="button" id="clearAllBtn" class="toggle-action clear-btn">Clear All</button>
        </div>
      `;

      document.getElementById("selectAllBtn").addEventListener("click", () => {
        lastTooltipKey = "";
        seriesList.forEach(item => { selectedSeries[item.name] = true; });
        seriesToggles.querySelectorAll(".toggle-pill").forEach(p => p.classList.remove("off"));
        if (bigChart) bigChart.setOption({ legend: { selected: selectedSeries } });
      });

      document.getElementById("clearAllBtn").addEventListener("click", () => {
        lastTooltipKey = "";
        seriesList.forEach(item => { selectedSeries[item.name] = false; });
        seriesToggles.querySelectorAll(".toggle-pill").forEach(p => p.classList.add("off"));
        if (bigChart) bigChart.setOption({ legend: { selected: selectedSeries } });
      });
    } else {
      seriesToggles.innerHTML = `
        <div class="toggle-bento-box single-row">
          ${seriesList.map(item => buildChipHtml(item.name)).join("")}
        </div>
      `;
    }

    seriesToggles.querySelectorAll(".toggle-pill").forEach(pill => {
      pill.addEventListener("click", () => {
        lastTooltipKey = "";
        const name = pill.dataset.series;
        selectedSeries[name] = !selectedSeries[name];
        pill.classList.toggle("off", !selectedSeries[name]);
        if (bigChart) bigChart.setOption({ legend: { selected: selectedSeries } });
      });
    });
  }

  function initBigChartInstance() {
    if (bigChart) return;
    bigChart = echarts.init(document.getElementById("bigChart"), null, { renderer: "canvas" });

    bigChart.on("datazoom", (evt) => {
      if (isProgrammaticZoom) return;
      const payload = (evt.batch && evt.batch[0]) ? evt.batch[0] : evt;
      if (payload.start !== undefined && payload.end !== undefined) {
        zoomStartPct = payload.start;
        zoomEndPct = payload.end;
        const isFull = zoomStartPct <= 0.1 && zoomEndPct >= 99.9;
        activePresetMin = isFull ? 0 : null;
        chunkStartSec = isFull ? 0 : pctToSec(zoomStartPct);
        chunkEndSec = isFull ? totalDurationSec : pctToSec(zoomEndPct);
        updateRulerUI();
      }
    });
  }

  function renderBigChart(tab, focusTime = null) {
    const s = latestSeries;
    initBigChartInstance();
    lastTooltipKey = "";

    if (focusTime && s.time.length > 0) {
      const idx = s.time.indexOf(focusTime);
      if (idx !== -1) {
        const center = (idx / Math.max(1, s.time.length - 1)) * 100;
        zoomStartPct = Math.max(0, center - 8);
        zoomEndPct = Math.min(100, center + 8);
        activePresetMin = null;
        chunkStartSec = pctToSec(zoomStartPct);
        chunkEndSec = pctToSec(zoomEndPct);
      }
    }

    const axisLineStyle = { color: "rgba(168, 85, 247, 0.25)" };
    const splitLineStyle = { color: "rgba(148, 163, 184, 0.08)", type: "dashed" };
    const yAxisBase = {
      type: "value",
      splitNumber: 4,
      nameGap: 7,
      nameTextStyle: { color: "#94a3b8", fontSize: 10 },
      axisLabel: { color: "#94a3b8", fontSize: 10 }
    };

    if (tab === "all") {
      const allSeries = [
        makeSeries("FPS", s.fps, 2.0, { xAxisIndex: 0, yAxisIndex: 0, areaAlpha: 0.14 }),
        makeSeries("1% Low", s.fps_1pct_low, 1.5, { xAxisIndex: 0, yAxisIndex: 0 }),
        makeSeries("Frametime (ms)", s.frametime_ms, 1.5, { xAxisIndex: 0, yAxisIndex: 1 }),
        makeSeries("CPU Package (°C)", s.cpu_temp, 1.9, { xAxisIndex: 1, yAxisIndex: 2, areaAlpha: 0.1 }),
        makeSeries("GPU Temp (°C)", s.gpu_temp, 1.9, { xAxisIndex: 1, yAxisIndex: 2, areaAlpha: 0.1 }),
        makeSeries("GPU Hot Spot (°C)", s.gpu_hotspot, 1.4, { xAxisIndex: 1, yAxisIndex: 2, lineType: "dashed" }),
        makeSeries("GPU Clock (MHz)", s.gpu_clock, 1.4, { xAxisIndex: 1, yAxisIndex: 3 }),
        makeSeries("GPU Power (W)", s.gpu_power, 1.9, { xAxisIndex: 2, yAxisIndex: 4, areaAlpha: 0.1 }),
        makeSeries("CPU Power (W)", s.cpu_power, 1.5, { xAxisIndex: 2, yAxisIndex: 4 }),
        makeSeries("GPU Load (%)", s.gpu_load, 1.5, { xAxisIndex: 2, yAxisIndex: 5 }),
        makeSeries("CPU Usage (%)", s.cpu_usage, 1.5, { xAxisIndex: 2, yAxisIndex: 5 })
      ];

      renderTogglePills(allSeries, "all");

      bigChart.setOption({
        animation: false,
        backgroundColor: "transparent",
        tooltip: buildTooltipConfig(),
        axisPointer: {
          link: [{ xAxisIndex: "all" }],
          animation: false,
          lineStyle: { color: "rgba(255, 255, 255, 0.92)", width: 1.2, type: "solid" }
        },
        legend: { show: false, selected: selectedSeries },
        grid: [
          { left: 52, right: 56, top: "6%", height: "23%" },
          { left: 52, right: 56, top: "39%", height: "23%" },
          { left: 52, right: 56, top: "72%", height: "22%" }
        ],
        xAxis: [
          { type: "category", gridIndex: 0, data: s.time, axisLabel: { show: false }, axisLine: { lineStyle: axisLineStyle }, axisTick: { show: false } },
          { type: "category", gridIndex: 1, data: s.time, axisLabel: { show: false }, axisLine: { lineStyle: axisLineStyle }, axisTick: { show: false } },
          { type: "category", gridIndex: 2, data: s.time, axisLabel: { color: "#94a3b8", fontSize: 10.5, fontFamily: "JetBrains Mono" }, axisLine: { lineStyle: axisLineStyle } }
        ],
        yAxis: [
          { ...yAxisBase, gridIndex: 0, name: "FPS", splitLine: { lineStyle: splitLineStyle } },
          { ...yAxisBase, gridIndex: 0, name: "ms", splitLine: { show: false } },
          { ...yAxisBase, gridIndex: 1, name: "°C", splitLine: { lineStyle: splitLineStyle } },
          { ...yAxisBase, gridIndex: 1, name: "MHz", splitLine: { show: false } },
          { ...yAxisBase, gridIndex: 2, name: "W", splitLine: { lineStyle: splitLineStyle } },
          { ...yAxisBase, gridIndex: 2, name: "%", splitLine: { show: false } }
        ],
        dataZoom: [
          {
            type: "inside",
            xAxisIndex: [0, 1, 2],
            start: zoomStartPct,
            end: zoomEndPct,
            zoomOnMouseWheel: true,
            moveOnMouseMove: true,
            moveOnMouseWheel: false
          }
        ],
        series: allSeries
      }, true);

      updateRulerUI();
      bigChart.resize();
      return;
    }

    const configs = {
      fps: {
        left: "FPS", right: "ms",
        series: [
          makeSeries("FPS", s.fps, 2.2, { areaAlpha: 0.2 }),
          makeSeries("1% Low", s.fps_1pct_low, 1.7, { areaAlpha: 0.1 }),
          makeSeries("Frametime (ms)", s.frametime_ms, 1.6, { yAxisIndex: 1 })
        ]
      },
      thermals: {
        left: "°C", right: "MHz",
        series: [
          makeSeries("CPU Package (°C)", s.cpu_temp, 2.2, { areaAlpha: 0.16 }),
          makeSeries("GPU Temp (°C)", s.gpu_temp, 2.2, { areaAlpha: 0.14 }),
          makeSeries("GPU Hot Spot (°C)", s.gpu_hotspot, 1.6, { lineType: "dashed" }),
          makeSeries("GPU Clock (MHz)", s.gpu_clock, 1.6, { yAxisIndex: 1 })
        ]
      },
      power: {
        left: "Watts", right: "%",
        series: [
          makeSeries("GPU Power (W)", s.gpu_power, 2.2, { areaAlpha: 0.16 }),
          makeSeries("CPU Power (W)", s.cpu_power, 1.7, { areaAlpha: 0.1 }),
          makeSeries("GPU Load (%)", s.gpu_load, 1.6, { yAxisIndex: 1 }),
          makeSeries("CPU Usage (%)", s.cpu_usage, 1.6, { yAxisIndex: 1 })
        ]
      }
    };

    const cfg = configs[tab];
    renderTogglePills(cfg.series, tab);

    bigChart.setOption({
      animation: false,
      backgroundColor: "transparent",
      tooltip: buildTooltipConfig(),
      axisPointer: {
        animation: false,
        lineStyle: { color: "rgba(255, 255, 255, 0.92)", width: 1.2, type: "solid" }
      },
      legend: { show: false, selected: selectedSeries },
      grid: { left: 52, right: 56, top: 26, bottom: 26 },
      xAxis: {
        type: "category",
        data: s.time,
        axisLabel: { color: "#94a3b8", fontFamily: "JetBrains Mono", fontSize: 10.5 },
        axisLine: { lineStyle: axisLineStyle }
      },
      yAxis: [
        { ...yAxisBase, splitNumber: 6, name: cfg.left, splitLine: { lineStyle: splitLineStyle } },
        { ...yAxisBase, splitNumber: 6, name: cfg.right, splitLine: { show: false } }
      ],
      dataZoom: [
        {
          type: "inside",
          start: zoomStartPct,
          end: zoomEndPct,
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: false
        }
      ],
      series: cfg.series
    }, true);

    updateRulerUI();
    bigChart.resize();
  }

  // Modal & Tab Events
  function open(tab = currentTab, focusTime = null) {
    if (!latestSeries) return;
    currentTab = tab;
    lastTooltipKey = "";
    document.querySelectorAll(".tab-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.tab === currentTab);
    });
    graphModal.classList.remove("hidden");
    requestAnimationFrame(() => renderBigChart(currentTab, focusTime));
  }

  function close() { graphModal.classList.add("hidden"); }
  function isOpen() { return !graphModal.classList.contains("hidden"); }

  function setSessionData(series) {
    latestSeries = series;
    selectedSeries = {};
    lastTooltipKey = "";
    zoomStartPct = 0;
    zoomEndPct = 100;
    activePresetMin = 0;
    buildElapsedTimeline(series.time);
    renderRulerTicks();
  }

  closeGraphBtn.addEventListener("click", close);
  resetZoomBtn.addEventListener("click", () => applyExactChunk(0, totalDurationSec, 0));

  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      currentTab = btn.dataset.tab;
      lastTooltipKey = "";
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      renderBigChart(currentTab);
    });
  });

  document.addEventListener("keydown", (e) => {
    if (!isOpen()) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepTimeline(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepTimeline(1);
    }
  });

  window.addEventListener("resize", () => {
    if (bigChart && isOpen()) bigChart.resize();
  });

  window.GraphModal = { setSessionData, open, close, isOpen };
})();