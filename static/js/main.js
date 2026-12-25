(() => {
  const landingWrap = document.getElementById("landingWrap");
  const dropzone = document.getElementById("dropzone");
  const dropzoneTitle = document.getElementById("dropzoneTitle");
  const fileInput = document.getElementById("fileInput");
  const errorBox = document.getElementById("errorBox");
  const dashboard = document.getElementById("dashboard");
  const verdictPill = document.getElementById("verdictPill");
  const openGraphBtn = document.getElementById("openGraphBtn");
  const newFileBtn = document.getElementById("newFileBtn");
  const spikesModal = document.getElementById("spikesModal");
  const closeSpikesBtn = document.getElementById("closeSpikesBtn");

  let sparkChart = null;

  const esc = (str) => String(str ?? "").replace(/[&<>"']/g, m => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[m]));
  const fmt = (v, suffix = "") => (v === null || v === undefined ? "—" : `${v}${suffix}`);

  // File Upload Interactions
  dropzone.addEventListener("click", () => fileInput.click());
  newFileBtn.addEventListener("click", () => fileInput.click());

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files.length) uploadFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) {
      uploadFile(fileInput.files[0]);
      fileInput.value = "";
    }
  });

  // Modal Triggers
  openGraphBtn.addEventListener("click", () => window.GraphModal.open());
  document.getElementById("heroFpsCard").addEventListener("click", () => window.GraphModal.open("fps"));

  function openSpikesModal() { spikesModal.classList.remove("hidden"); }
  function closeSpikesModal() { spikesModal.classList.add("hidden"); }
  closeSpikesBtn.addEventListener("click", closeSpikesModal);
  spikesModal.addEventListener("click", (e) => {
    if (e.target === spikesModal) closeSpikesModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!spikesModal.classList.contains("hidden")) closeSpikesModal();
    else if (window.GraphModal.isOpen()) window.GraphModal.close();
  });

  async function uploadFile(file) {
    errorBox.style.display = "none";
    dropzoneTitle.textContent = `Analyzing ${file.name}...`;
    newFileBtn.disabled = true;
    newFileBtn.textContent = "Analyzing...";

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch("/analyze", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      renderDashboard(data);
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.style.display = "block";
    } finally {
      dropzoneTitle.textContent = "Drop your HWiNFO64 CSV log here";
      newFileBtn.disabled = false;
      newFileBtn.textContent = "Load New CSV";
    }
  }

  function setStatusDot(id, level) {
    const el = document.getElementById(id);
    if (el) el.className = `status-dot ${level}`;
  }

  function renderSystemInfo(sys) {
    const container = document.getElementById("systemInfoContainer");
    if (!sys || sys.status === "missing") {
      container.innerHTML = `
        <div class="sys-notice">
          <strong>System info values are missing</strong> from this CSV file. Make sure HWiNFO64 logging was stopped cleanly and CPU/GPU/Memory sensors were enabled.
        </div>
      `;
      return;
    }

    const { cpu, gpu, ram } = sys;
    const noticeHtml = (sys.status === "partial" && sys.missing_fields && sys.missing_fields.length)
      ? `<div class="sys-notice">Some system info values are missing from this CSV: <strong>${esc(sys.missing_fields.join(", "))}</strong>.</div>`
      : "";

    const sysChips = [];
    if (ram.total_gb !== null) {
      const ramLabel = ram.type ? `${ram.total_gb} GB ${ram.type}` : `${ram.total_gb} GB`;
      sysChips.push(`<span class="chip"><strong>${esc(ramLabel)}</strong></span>`);
    } else {
      sysChips.push(`<span class="chip missing">RAM: Not in CSV</span>`);
    }
    if (gpu.igpu && gpu.igpu !== gpu.name) {
      sysChips.push(`<span class="chip">iGPU: <strong>${esc(gpu.igpu)}</strong></span>`);
    }

    const cpuChips = [];
    if (cpu.cores !== null) {
      const split = (cpu.p_cores !== null && cpu.e_cores !== null) ? ` (${cpu.p_cores}P + ${cpu.e_cores}E)` : "";
      cpuChips.push(`<span class="chip"><strong>${cpu.cores} Cores</strong>${split}</span>`);
    } else {
      cpuChips.push(`<span class="chip missing">Cores: Not in CSV</span>`);
    }
    if (cpu.threads !== null) cpuChips.push(`<span class="chip"><strong>${cpu.threads} Threads</strong></span>`);
    if (cpu.pl1_w !== null && cpu.pl2_w !== null) {
      cpuChips.push(`<span class="chip">PL1/PL2: <strong>${cpu.pl1_w}W / ${cpu.pl2_w}W</strong></span>`);
    }

    const gpuChips = [];
    if (gpu.vram_gb !== null) {
      gpuChips.push(`<span class="chip"><strong>${gpu.vram_gb} GB</strong> VRAM</span>`);
    } else {
      gpuChips.push(`<span class="chip missing">VRAM: Not in CSV</span>`);
    }
    if (gpu.power_rated_w !== null || gpu.power_max_w !== null) {
      const pwr = (gpu.power_rated_w !== null && gpu.power_max_w !== null)
        ? `${gpu.power_rated_w}W / ${gpu.power_max_w}W Max`
        : `${gpu.power_max_w || gpu.power_rated_w}W`;
      gpuChips.push(`<span class="chip">TGP: <strong>${pwr}</strong></span>`);
    }
    if (gpu.thermal_limit_c !== null) {
      gpuChips.push(`<span class="chip">Thermal Cap: <strong>${gpu.thermal_limit_c}°C</strong></span>`);
    }

    container.innerHTML = `
      ${noticeHtml}
      <div class="sys-grid">
        <div class="card">
          <div class="sys-card-head">
            <div class="icon-badge indigo">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>
            </div>
            <div>
              <div class="sys-label">System &amp; RAM</div>
              <div class="sys-name ${sys.system ? "" : "missing-val"}">${esc(sys.system || "System model missing in CSV")}</div>
            </div>
          </div>
          <div class="chip-row">${sysChips.join("")}</div>
        </div>

        <div class="card">
          <div class="sys-card-head">
            <div class="icon-badge cyan">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/></svg>
            </div>
            <div>
              <div class="sys-label">Processor</div>
              <div class="sys-name ${cpu.name ? "" : "missing-val"}">${esc(cpu.name || "CPU name missing in CSV")}</div>
            </div>
          </div>
          <div class="chip-row">${cpuChips.join("")}</div>
        </div>

        <div class="card">
          <div class="sys-card-head">
            <div class="icon-badge green">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="8" cy="12" r="2.5"/><circle cx="16" cy="12" r="2.5"/></svg>
            </div>
            <div>
              <div class="sys-label">Graphics</div>
              <div class="sys-name ${gpu.name ? "" : "missing-val"}">${esc(gpu.name || "GPU name missing in CSV")}</div>
            </div>
          </div>
          <div class="chip-row">${gpuChips.join("")}</div>
        </div>
      </div>
    `;
  }

  function diagIconSvg(sev) {
    if (sev === "pass") return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    if (sev === "critical") return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
    if (sev === "warning") return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
    return `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
  }

  function renderDashboard(data) {
    const { system_info, kpis, diagnostics, top_spikes, series } = data;
    window.GraphModal.setSessionData(series);

    landingWrap.classList.add("hidden");
    openGraphBtn.classList.remove("hidden");
    newFileBtn.classList.remove("hidden");
    dashboard.style.display = "block";

    // Header Verdict Pill
    const critCount = diagnostics.filter(d => d.severity === "critical").length;
    const warnCount = diagnostics.filter(d => d.severity === "warning").length;
    verdictPill.classList.remove("hidden", "pass", "warning", "critical");
    if (critCount > 0) {
      verdictPill.classList.add("critical");
      verdictPill.innerHTML = `<span class="vdot"></span>${critCount} critical${warnCount ? ` • ${warnCount} warning${warnCount > 1 ? "s" : ""}` : ""}`;
    } else if (warnCount > 0) {
      verdictPill.classList.add("warning");
      verdictPill.innerHTML = `<span class="vdot"></span>${warnCount} warning${warnCount > 1 ? "s" : ""} found`;
    } else {
      verdictPill.classList.add("pass");
      verdictPill.innerHTML = `<span class="vdot"></span>Session healthy`;
    }

    renderSystemInfo(system_info);

    // Performance Stats KPIs
    document.getElementById("kpiAvgFps").textContent = fmt(kpis.avg_fps);
    document.getElementById("kpiFpsSub").textContent =
      `1% Low: ${fmt(kpis.avg_1pct_low)} • Max: ${fmt(kpis.max_fps)} • Min: ${fmt(kpis.min_fps)}`;

    document.getElementById("kpiFrametime").textContent = fmt(kpis.median_frametime_ms, " ms");
    document.getElementById("kpiFrametimeSub").textContent =
      `Avg: ${fmt(kpis.avg_frametime_ms, " ms")} • Peak: ${fmt(kpis.max_frametime_ms, " ms")}`;
    setStatusDot("dotFrametime", kpis.max_frametime_ms > 50 ? "critical" : (kpis.max_frametime_ms > 28 ? "warning" : "pass"));

    const hasCpuP = kpis.avg_cpu_power !== null && kpis.avg_cpu_power !== undefined;
    const hasGpuP = kpis.avg_gpu_power !== null && kpis.avg_gpu_power !== undefined;
    document.getElementById("kpiPower").textContent = (hasCpuP || hasGpuP)
      ? `${((kpis.avg_cpu_power || 0) + (kpis.avg_gpu_power || 0)).toFixed(1)} W`
      : "—";
    document.getElementById("kpiPowerSub").textContent =
      `CPU: ${fmt(kpis.avg_cpu_power, "W")} • GPU: ${fmt(kpis.avg_gpu_power, "W")} (Peak ${fmt(kpis.max_gpu_power, "W")})`;

    document.getElementById("kpiCpuTemp").textContent = fmt(kpis.avg_cpu_temp, "°C");
    document.getElementById("kpiCpuTempSub").textContent =
      `Peak: ${fmt(kpis.max_cpu_temp, "°C")} • Clock: ${fmt(kpis.avg_cpu_clock, " MHz")}`;
    const cpuPct = kpis.avg_cpu_temp ? Math.min(100, Math.max(0, kpis.avg_cpu_temp)) : 0;
    const barCpu = document.getElementById("barCpuTemp");
    barCpu.style.width = `${cpuPct}%`;
    barCpu.style.background = cpuPct > 88 ? "var(--critical)" : (cpuPct > 76 ? "var(--warning)" : "var(--pass)");
    setStatusDot("dotCpuTemp", cpuPct > 88 ? "critical" : (cpuPct > 76 ? "warning" : "pass"));

    document.getElementById("kpiGpuTemp").textContent = `${fmt(kpis.avg_gpu_temp, "°C")} / ${fmt(kpis.avg_gpu_hotspot, "°C")}`;
    document.getElementById("kpiGpuTempSub").textContent =
      `Peak: ${fmt(kpis.max_gpu_temp, "°C")} • Hot Spot Delta: ${fmt(kpis.gpu_hotspot_delta, "°C")}`;
    const gpuPct = kpis.avg_gpu_temp ? Math.min(100, Math.max(0, kpis.avg_gpu_temp)) : 0;
    const gpuWarn = (kpis.avg_gpu_temp > 83 || kpis.max_gpu_hotspot > 95);
    const barGpu = document.getElementById("barGpuTemp");
    barGpu.style.width = `${gpuPct}%`;
    barGpu.style.background = gpuWarn ? "var(--warning)" : "var(--pass)";
    setStatusDot("dotGpuTemp", gpuWarn ? "warning" : "pass");

    document.getElementById("kpiThrottle").textContent = `${kpis.cpu_thermal_throttle_pct}% CPU`;
    document.getElementById("kpiThrottleSub").textContent =
      `${kpis.gpu_thermal_limit_pct}% GPU limit • PROCHOT: ${kpis.cpu_prochot_pct}%`;
    const thLevel = (kpis.cpu_thermal_throttle_pct > 15 || kpis.gpu_thermal_limit_pct > 2 || kpis.cpu_prochot_pct > 1)
      ? "critical"
      : (kpis.cpu_thermal_throttle_pct > 5 ? "warning" : "pass");
    setStatusDot("dotThrottle", thLevel);

    document.getElementById("kpiVram").textContent = fmt(kpis.max_vram_pct, "%");
    const totalVramMb = system_info?.gpu?.vram_mb;
    const vramMbText = totalVramMb ? `${fmt(kpis.max_vram_mb)} / ${totalVramMb} MB` : `${fmt(kpis.max_vram_mb, " MB")}`;
    document.getElementById("kpiVramSub").textContent = `VRAM: ${vramMbText} • Peak RAM: ${fmt(kpis.max_ram_load, "%")}`;
    const vramPct = kpis.max_vram_pct ? Math.min(100, Math.max(0, kpis.max_vram_pct)) : 0;
    const barVram = document.getElementById("barVram");
    barVram.style.width = `${vramPct}%`;
    barVram.style.background = vramPct >= 92 ? "var(--warning)" : "var(--accent)";
    setStatusDot("dotVram", vramPct >= 92 ? "warning" : "pass");

    // Compute Avg & Max RAM Usage for Memory Card
    const ramVals = (series?.ram_load || [])
      .filter(v => v !== null && v !== undefined && !Number.isNaN(Number(v)))
      .map(Number);
    const avgRamLoad = ramVals.length
      ? Number((ramVals.reduce((a, b) => a + b, 0) / ramVals.length).toFixed(1))
      : null;
    const maxRamLoad = (kpis.max_ram_load !== null && kpis.max_ram_load !== undefined)
      ? kpis.max_ram_load
      : (ramVals.length ? Number(Math.max(...ramVals).toFixed(1)) : null);

    // Symmetrical 2x2 Diagnostics Grid
    const CATEGORIES = ["Smoothness", "Thermals", "Bottleneck", "Memory"];
    const SEV_RANK = { critical: 3, warning: 2, info: 1, pass: 0 };
    const SEV_LABEL = { critical: "Critical", warning: "Warning", info: "Info", pass: "Healthy" };

    const diagContainer = document.getElementById("diagnosticsList");
    diagContainer.innerHTML = CATEGORIES.map(cat => {
      const items = diagnostics.filter(d => d.category === cat);
      const worstSev = items.length
        ? items.reduce((a, b) => (SEV_RANK[b.severity] > SEV_RANK[a.severity] ? b : a)).severity
        : "pass";

      const ramStripHtml = cat === "Memory" ? `
        <div class="ram-summary-strip">
          <div class="ram-stat-box">
            <span class="ram-stat-label">Avg RAM Usage</span>
            <span class="ram-stat-val mono ${avgRamLoad >= 85 ? "warn" : ""}">${fmt(avgRamLoad, "%")}</span>
          </div>
          <div class="ram-stat-box">
            <span class="ram-stat-label">Max RAM Usage</span>
            <span class="ram-stat-val mono ${maxRamLoad >= 90 ? "warn" : ""}">${fmt(maxRamLoad, "%")}</span>
          </div>
        </div>
      ` : "";

      const itemsHtml = items.length
        ? items.map(d => {
            const isSpikeRule = d.id === "SEVERE_STUTTER_SPIKE" || d.title.toLowerCase().includes("frametime spikes");
            return `
              <div class="diag-tile ${d.severity} ${isSpikeRule ? "diag-clickable" : ""}" ${isSpikeRule ? 'data-open-spikes="true" title="Click to inspect Top 3 Frametime Spikes"' : ""}>
                <div class="diag-icon ${d.severity}">${diagIconSvg(d.severity)}</div>
                <div>
                  <div class="diag-title">${esc(d.title)}</div>
                  <div class="diag-msg">${esc(d.message)}</div>
                  ${isSpikeRule ? '<span class="diag-cta">View Top 3 Spikes →</span>' : ""}
                </div>
              </div>
            `;
          }).join("")
        : `
            <div class="diag-tile pass">
              <div class="diag-icon pass">${diagIconSvg("pass")}</div>
              <div>
                <div class="diag-title">All Clear</div>
                <div class="diag-msg">No ${cat.toLowerCase()} issues detected during active gameplay.</div>
              </div>
            </div>
          `;

      return `
        <div class="card diag-cat-card">
          <div class="diag-cat-head">
            <span class="diag-cat-title">${cat}</span>
            <span class="diag-cat-badge ${worstSev}">${SEV_LABEL[worstSev]}</span>
          </div>
          ${ramStripHtml}
          <div class="diag-cat-list">${itemsHtml}</div>
        </div>
      `;
    }).join("");

    diagContainer.querySelectorAll('[data-open-spikes="true"]').forEach(tile => {
      tile.addEventListener("click", openSpikesModal);
    });

    // Top 3 Frametime Spikes Modal
    const spikesEl = document.getElementById("spikesList");
    if (!top_spikes.length) {
      spikesEl.innerHTML = `<div class="kpi-sub">No frametime data detected in this CSV.</div>`;
    } else {
      spikesEl.innerHTML = top_spikes.map(s => `
        <div class="spike-item" data-time="${esc(s.time)}">
          <span class="spike-time mono">${esc(s.time)}</span>
          <span class="spike-ft mono">${fmt(s.frametime_ms, " ms")}</span>
          <span class="mono">${fmt(s.fps, " FPS")}</span>
          <span class="spike-muted mono">CPU ${fmt(s.cpu_busy_ms, "ms")} / GPU ${fmt(s.gpu_busy_ms, "ms")}</span>
          <span class="spike-muted mono">${fmt(s.cpu_temp, "°")} / ${fmt(s.gpu_temp, "°")}</span>
          <span class="spike-arrow">→</span>
        </div>
      `).join("");

      spikesEl.querySelectorAll(".spike-item").forEach(row => {
        row.addEventListener("click", () => {
          closeSpikesModal();
          window.GraphModal.open("all", row.dataset.time);
        });
      });
    }

    requestAnimationFrame(() => renderSparkline(series));
  }

  function downsample(arr, maxPoints = 120) {
    if (!arr || arr.length <= maxPoints) return arr || [];
    const step = Math.ceil(arr.length / maxPoints);
    return arr.filter((_, i) => i % step === 0);
  }

  function renderSparkline(s) {
    const el = document.getElementById("sparkChart");
    if (sparkChart) sparkChart.dispose();
    sparkChart = echarts.init(el);

    const fpsData = downsample(s.fps, 90);
    sparkChart.setOption({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 4, right: 6, top: 10, bottom: 6 },
      xAxis: { type: "category", show: false, data: fpsData.map((_, i) => i) },
      yAxis: { type: "value", show: false, scale: true },
      series: [{
        type: "line",
        smooth: 0.35,
        symbol: "none",
        showSymbol: false,
        silent: true,
        data: fpsData,
        lineStyle: { color: "#38bdf8", width: 2.2 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: "rgba(56, 189, 248, 0.32)" },
            { offset: 1, color: "rgba(56, 189, 248, 0.0)" }
          ])
        }
      }]
    });
  }

  window.addEventListener("resize", () => {
    if (sparkChart) sparkChart.resize();
  });
})();