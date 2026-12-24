import json
import re
import sys
from pathlib import Path
import numpy as np
import pandas as pd

# Exact 21 tracked attributes mapped with primary HWiNFO names + fallbacks
COLUMN_MAP = {
    # FPS & Frametime
    "fps": ["Framerate Presented (avg) [FPS]", "Framerate [FPS]"],
    "fps_1pct_low": ["Framerate Presented (1% low) [FPS]", "Framerate 1% Low [FPS]"],
    "frametime_ms": ["Frame Time Presented (avg) [ms]", "Frametime [ms]"],
    # Temperature
    "cpu_temp": ["CPU Package [°C]", "CPU (Tctl/Tdie) [°C]", "Core Temperatures (avg) [°C]"],
    "gpu_temp": ["GPU Temperature [°C]"],
    "gpu_hotspot": ["GPU Hot Spot Temperature [°C]"],
    # Clock Speed
    "cpu_clock": ["Core Clocks (avg) [MHz]", "Core Effective Clocks (avg) [MHz]"],
    "gpu_clock": ["GPU Clock [MHz]"],
    # Power
    "cpu_power": ["CPU Package Power [W]"],
    "gpu_power": ["GPU Power [W]"],
    # Usage
    "cpu_usage": ["Total CPU Usage [%]"],
    "gpu_load": ["GPU Core Load [%]"],
    # RAM & VRAM
    "ram_load": ["Physical Memory Load [%]"],
    "vram_allocated_mb": ["GPU Memory Allocated [MB]", "GPU D3D Memory Dedicated [MB]"],
    "vram_usage_pct": ["GPU Memory Usage [%]"],
    # Throttling Flags
    "cpu_thermal_throttle": ["Core Thermal Throttling (avg) [Yes/No]", "Package/Ring Thermal Throttling [Yes/No]"],
    "cpu_prochot": ["IA: PROCHOT [Yes/No]"],
    "gpu_thermal_limit": ["Performance Limit - Thermal [Yes/No]"],
    "gpu_power_limit": ["Performance Limit - Power [Yes/No]"],
    # Bottleneck Split
    "gpu_busy_ms": ["GPU Busy (avg) [ms]"],
    "cpu_busy_ms": ["CPU Busy (avg) [ms]"],
}


def resolve_columns(df_columns):
    """Match logical keys to exact CSV columns (preserving 1st occurrence for duplicates)."""
    resolved = {}
    cols_list = list(df_columns)
    for key, candidates in COLUMN_MAP.items():
        found = None
        for cand in candidates:
            if cand in cols_list:
                found = cand
                break
        resolved[key] = found
    return resolved


def round_to_standard_gb(raw_gb):
    """Snap usable memory (e.g., 31.73 GB or 5.99 GB) to standard hardware capacity when close."""
    if raw_gb is None or np.isnan(raw_gb) or raw_gb <= 0:
        return None
    standards = [2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64, 96, 128, 256]
    nearest = min(standards, key=lambda s: abs(s - raw_gb))
    if nearest * 0.90 <= raw_gb <= nearest * 1.03:
        return nearest
    return round(float(raw_gb), 1)


def extract_system_info(raw_df, clean_df):
    """Extract CPU, GPU, core/thread counts, VRAM, RAM, and power limits from the CSV."""
    system_name = None
    cpu_name = None
    gpu_name = None
    igpu_name = None
    ram_type = None

    # 1. Read hardware names from HWiNFO64's trailing footer row (if present)
    if len(raw_df) >= 2:
        second_last = str(raw_df.iloc[-2, 0]).strip() if pd.notna(raw_df.iloc[-2, 0]) else ""
        last = str(raw_df.iloc[-1, 0]).strip() if pd.notna(raw_df.iloc[-1, 0]) else ""
        if second_last == "Date" and last == "":
            labels = [str(v).strip() for v in raw_df.iloc[-1].dropna().unique() if str(v).strip()]
            for label in labels:
                if system_name is None and label.startswith("System:"):
                    system_name = label.split("System:", 1)[1].strip()
                elif cpu_name is None and re.match(r"^CPU \[#\d+\]:", label):
                    cleaned = re.sub(r"^CPU \[#\d+\]:\s*", "", label)
                    cpu_name = cleaned.split(":")[0].strip()
                elif gpu_name is None and re.match(r"^(dGPU|GPU) \[#\d+\]:", label):
                    gpu_name = re.sub(r"^(dGPU|GPU) \[#\d+\]:\s*", "", label).strip()
                elif igpu_name is None and re.match(r"^iGPU \[#\d+\]:", label):
                    igpu_name = re.sub(r"^iGPU \[#\d+\]:\s*", "", label).strip()
                elif ram_type is None:
                    m = re.search(r"\b(DDR[345]|LPDDR[45]X?)\b", label, re.IGNORECASE)
                    if m:
                        ram_type = m.group(1).upper()

            if gpu_name is None and igpu_name is not None:
                gpu_name = igpu_name

    cols = list(clean_df.columns)

    # 2. Detect CPU core & thread counts from per-core columns
    p_core_cols = [c for c in cols if re.match(r"^P-core\s+\d+\s+Clock \[MHz\]$", c)]
    e_core_cols = [c for c in cols if re.match(r"^E-core\s+\d+\s+Clock \[MHz\]$", c)]
    generic_core_cols = [c for c in cols if re.match(r"^Core\s+\d+\s+Clock \[MHz\]$", c)]

    p_cores = len(p_core_cols) if p_core_cols else None
    e_cores = len(e_core_cols) if e_core_cols else None
    if p_core_cols or e_core_cols:
        total_cores = len(p_core_cols) + len(e_core_cols)
    elif generic_core_cols:
        total_cores = len(generic_core_cols)
    else:
        core_ids = set()
        for c in cols:
            m = re.match(r"^(?:P-core|E-core|Core)\s+(\d+)\b", c)
            if m:
                core_ids.add(int(m.group(1)))
        total_cores = len(core_ids) if core_ids else None

    thread_cols = [
        c for c in cols
        if re.match(r"^(?:P-core|E-core|Core)\s+\d+\s+T\d+\s+Usage \[%\]$", c)
    ]
    if thread_cols:
        threads = len(thread_cols)
    else:
        usage_core_cols = [
            c for c in cols
            if re.match(r"^(?:P-core|E-core|Core)\s+\d+\s+Usage \[%\]$", c)
        ]
        threads = len(usage_core_cols) if usage_core_cols else None

    def median_val(col_name, digits=0):
        if col_name not in clean_df.columns:
            return None
        s = pd.to_numeric(clean_df[col_name], errors="coerce").dropna()
        if len(s) == 0:
            return None
        v = float(s.median())
        return int(round(v)) if digits == 0 else round(v, digits)

    # 3. CPU Static Power Limits (PL1 / PL2)
    cpu_pl1_w = median_val("PL1 Power Limit (Static) [W]")
    cpu_pl2_w = median_val("PL2 Power Limit (Static) [W]")

    # 4. GPU VRAM capacity (Allocated + Available, or fallback via Allocated / Usage%)
    vram_mb = None
    vram_gb = None
    if "GPU Memory Allocated [MB]" in clean_df.columns and "GPU Memory Available [MB]" in clean_df.columns:
        alloc = pd.to_numeric(clean_df["GPU Memory Allocated [MB]"], errors="coerce")
        avail = pd.to_numeric(clean_df["GPU Memory Available [MB]"], errors="coerce")
        total = (alloc + avail).dropna()
        if len(total) > 0:
            vram_mb = int(round(float(total.median())))
            vram_gb = round_to_standard_gb(vram_mb / 1024.0)
    elif "GPU Memory Allocated [MB]" in clean_df.columns and "GPU Memory Usage [%]" in clean_df.columns:
        alloc = pd.to_numeric(clean_df["GPU Memory Allocated [MB]"], errors="coerce")
        pct = pd.to_numeric(clean_df["GPU Memory Usage [%]"], errors="coerce")
        valid = (pct > 15) & alloc.notna()
        if valid.any():
            est_mb = (alloc[valid] / (pct[valid] / 100.0)).median()
            vram_mb = int(round(float(est_mb)))
            vram_gb = round_to_standard_gb(vram_mb / 1024.0)

    gpu_power_rated_w = median_val("GPU Power Limit (rated) [W]")
    gpu_power_max_w = median_val("GPU Power Limit (max) [W]")
    gpu_thermal_limit_c = median_val("GPU Thermal Limit [°C]")

    # 5. Total System RAM
    ram_total_gb = None
    if "Physical Memory Used [MB]" in clean_df.columns and "Physical Memory Available [MB]" in clean_df.columns:
        used = pd.to_numeric(clean_df["Physical Memory Used [MB]"], errors="coerce")
        avail = pd.to_numeric(clean_df["Physical Memory Available [MB]"], errors="coerce")
        ram_total = (used + avail).dropna()
        if len(ram_total) > 0:
            ram_total_gb = round_to_standard_gb(float(ram_total.median()) / 1024.0)

    # 6. Missing-field tracking
    missing_fields = []
    if cpu_name is None:
        missing_fields.append("CPU Name")
    if total_cores is None:
        missing_fields.append("CPU Core Count")
    if gpu_name is None:
        missing_fields.append("GPU Name")
    if vram_gb is None:
        missing_fields.append("GPU VRAM")
    if ram_total_gb is None:
        missing_fields.append("System RAM")

    if len(missing_fields) == 5:
        status = "missing"
    elif len(missing_fields) > 0:
        status = "partial"
    else:
        status = "complete"

    return {
        "status": status,
        "missing_fields": missing_fields,
        "system": system_name,
        "cpu": {
            "name": cpu_name,
            "cores": total_cores,
            "p_cores": p_cores,
            "e_cores": e_cores,
            "threads": threads,
            "pl1_w": cpu_pl1_w,
            "pl2_w": cpu_pl2_w,
        },
        "gpu": {
            "name": gpu_name,
            "igpu": igpu_name,
            "vram_gb": vram_gb,
            "vram_mb": vram_mb,
            "power_rated_w": gpu_power_rated_w,
            "power_max_w": gpu_power_max_w,
            "thermal_limit_c": gpu_thermal_limit_c,
        },
        "ram": {
            "total_gb": ram_total_gb,
            "type": ram_type,
        },
    }


def load_hwinfo_csv(filepath):
    """Read an HWiNFO64 CSV cleanly, extract system info, and strip trailing footer rows."""
    raw_df = pd.read_csv(filepath, encoding="latin1", low_memory=False)
    df = raw_df

    # Strip trailing duplicate header row ('Date') and empty/footer rows
    if "Date" in df.columns:
        df = df[df["Date"].notna() & (df["Date"].astype(str).str.strip() != "Date")].copy()

    df = df.reset_index(drop=True)
    system_info = extract_system_info(raw_df, df)

    # Parse timestamps
    if "Date" in df.columns and "Time" in df.columns:
        dt_str = df["Date"].astype(str).str.strip() + " " + df["Time"].astype(str).str.strip()
        timestamps = pd.to_datetime(dt_str, format="%d.%m.%Y %H:%M:%S.%f", errors="coerce")
        if timestamps.isna().all():
            timestamps = pd.to_datetime(dt_str, errors="coerce")
    else:
        timestamps = pd.Series(pd.NaT, index=df.index)

    df["_timestamp"] = timestamps
    if timestamps.notna().any():
        start_ts = timestamps.dropna().iloc[0]
        df["_elapsed_sec"] = (timestamps - start_ts).dt.total_seconds().fillna(0.0)
    else:
        df["_elapsed_sec"] = np.arange(len(df), dtype=float)

    return df, system_info


def to_num(df, col):
    if col is None or col not in df.columns:
        return pd.Series(np.nan, index=df.index, dtype=float)
    return pd.to_numeric(df[col], errors="coerce")


def to_yes_bool(df, col):
    if col is None or col not in df.columns:
        return pd.Series(False, index=df.index, dtype=bool)
    return df[col].astype(str).str.strip().str.lower() == "yes"


def yes_pct(series_bool):
    if len(series_bool) == 0:
        return 0.0
    return round(float(series_bool.mean() * 100.0), 1)


def safe_stat(series, fn, digits=1):
    s = series.dropna()
    if len(s) == 0:
        return None
    return round(float(fn(s)), digits)


def format_mmss(seconds):
    sec = max(0, int(round(seconds)))
    m, s = divmod(sec, 60)
    return f"{m:02d}:{s:02d}"


def analyze_csv(filepath):
    df, system_info = load_hwinfo_csv(filepath)
    col_map = resolve_columns(df.columns)

    # Build normalized dataframe with only the 21 tracked attributes
    clean = pd.DataFrame(index=df.index)
    clean["elapsed_sec"] = df["_elapsed_sec"]
    clean["time_label"] = clean["elapsed_sec"].apply(format_mmss)

    bool_keys = {"cpu_thermal_throttle", "cpu_prochot", "gpu_thermal_limit", "gpu_power_limit"}
    for key, col_name in col_map.items():
        if key in bool_keys:
            clean[key] = to_yes_bool(df, col_name)
        else:
            clean[key] = to_num(df, col_name)

    total_rows = len(clean)
    duration_sec = float(clean["elapsed_sec"].iloc[-1] - clean["elapsed_sec"].iloc[0]) if total_rows > 1 else 0.0
    polling_sec = float(clean["elapsed_sec"].diff().median()) if total_rows > 1 else 0.0

    # Active Gameplay Filter: drop menus/alt-tabs and first/last 4 seconds
    active_mask = pd.Series(True, index=clean.index)
    if clean["fps"].notna().any():
        active_mask &= clean["fps"] >= 10.0
    if clean["gpu_load"].notna().any():
        active_mask &= clean["gpu_load"] >= 15.0
    if duration_sec > 20.0:
        active_mask &= (clean["elapsed_sec"] >= 4.0) & (clean["elapsed_sec"] <= duration_sec - 4.0)

    active = clean[active_mask].copy()
    if len(active) < 5:
        active = clean.copy()

    # --- KPI Calculations ---
    avg_fps = safe_stat(active["fps"], pd.Series.mean)
    median_fps = safe_stat(active["fps"], pd.Series.median)
    avg_1pct_low = safe_stat(active["fps_1pct_low"], pd.Series.mean)
    min_fps = safe_stat(active["fps"], pd.Series.min)
    max_fps = safe_stat(active["fps"], pd.Series.max)

    avg_ft = safe_stat(active["frametime_ms"], pd.Series.mean)
    median_ft = safe_stat(active["frametime_ms"], pd.Series.median)
    max_ft = safe_stat(active["frametime_ms"], pd.Series.max)

    avg_cpu_temp = safe_stat(active["cpu_temp"], pd.Series.mean)
    max_cpu_temp = safe_stat(active["cpu_temp"], pd.Series.max)
    avg_gpu_temp = safe_stat(active["gpu_temp"], pd.Series.mean)
    max_gpu_temp = safe_stat(active["gpu_temp"], pd.Series.max)
    avg_gpu_hotspot = safe_stat(active["gpu_hotspot"], pd.Series.mean)
    max_gpu_hotspot = safe_stat(active["gpu_hotspot"], pd.Series.max)

    hotspot_delta = None
    if active["gpu_hotspot"].notna().any() and active["gpu_temp"].notna().any():
        hotspot_delta = safe_stat(active["gpu_hotspot"] - active["gpu_temp"], pd.Series.median)

    avg_cpu_clock = safe_stat(active["cpu_clock"], pd.Series.mean, 0)
    avg_gpu_clock = safe_stat(active["gpu_clock"], pd.Series.mean, 0)
    median_gpu_clock = safe_stat(active["gpu_clock"], pd.Series.median, 0)
    min_gpu_clock = safe_stat(active["gpu_clock"], pd.Series.min, 0)

    avg_cpu_power = safe_stat(active["cpu_power"], pd.Series.mean)
    max_cpu_power = safe_stat(active["cpu_power"], pd.Series.max)
    avg_gpu_power = safe_stat(active["gpu_power"], pd.Series.mean)
    max_gpu_power = safe_stat(active["gpu_power"], pd.Series.max)

    avg_cpu_usage = safe_stat(active["cpu_usage"], pd.Series.mean)
    avg_gpu_load = safe_stat(active["gpu_load"], pd.Series.mean)

    avg_ram_load = safe_stat(active["ram_load"], pd.Series.mean)
    max_ram_load = safe_stat(active["ram_load"], pd.Series.max)
    max_vram_mb = safe_stat(active["vram_allocated_mb"], pd.Series.max, 0)
    max_vram_pct = safe_stat(active["vram_usage_pct"], pd.Series.max)

    avg_gpu_busy = safe_stat(active["gpu_busy_ms"], pd.Series.mean)
    avg_cpu_busy = safe_stat(active["cpu_busy_ms"], pd.Series.mean)

    cpu_throttle_pct = yes_pct(active["cpu_thermal_throttle"])
    cpu_prochot_pct = yes_pct(active["cpu_prochot"])
    gpu_thermal_pct = yes_pct(active["gpu_thermal_limit"])
    gpu_power_pct = yes_pct(active["gpu_power_limit"])

    kpis = {
        "duration_min": round(duration_sec / 60.0, 1),
        "duration_label": format_mmss(duration_sec),
        "avg_fps": avg_fps,
        "median_fps": median_fps,
        "avg_1pct_low": avg_1pct_low,
        "min_fps": min_fps,
        "max_fps": max_fps,
        "avg_frametime_ms": avg_ft,
        "median_frametime_ms": median_ft,
        "max_frametime_ms": max_ft,
        "avg_cpu_temp": avg_cpu_temp,
        "max_cpu_temp": max_cpu_temp,
        "avg_gpu_temp": avg_gpu_temp,
        "max_gpu_temp": max_gpu_temp,
        "avg_gpu_hotspot": avg_gpu_hotspot,
        "max_gpu_hotspot": max_gpu_hotspot,
        "gpu_hotspot_delta": hotspot_delta,
        "avg_cpu_clock": avg_cpu_clock,
        "avg_gpu_clock": avg_gpu_clock,
        "min_gpu_clock": min_gpu_clock,
        "avg_cpu_power": avg_cpu_power,
        "max_cpu_power": max_cpu_power,
        "avg_gpu_power": avg_gpu_power,
        "max_gpu_power": max_gpu_power,
        "avg_cpu_usage": avg_cpu_usage,
        "avg_gpu_load": avg_gpu_load,
        "avg_ram_load": avg_ram_load,
        "max_ram_load": max_ram_load,
        "max_vram_mb": max_vram_mb,
        "max_vram_pct": max_vram_pct,
        "avg_gpu_busy_ms": avg_gpu_busy,
        "avg_cpu_busy_ms": avg_cpu_busy,
        "cpu_thermal_throttle_pct": cpu_throttle_pct,
        "cpu_prochot_pct": cpu_prochot_pct,
        "gpu_thermal_limit_pct": gpu_thermal_pct,
        "gpu_power_limit_pct": gpu_power_pct,
    }

    # --- Top 3 Worst Frametime Spikes ---
    top_spikes = []
    if active["frametime_ms"].notna().any():
        spike_rows = active.nlargest(3, "frametime_ms")
        for _, row in spike_rows.iterrows():
            top_spikes.append({
                "time": row["time_label"],
                "frametime_ms": round(float(row["frametime_ms"]), 1),
                "fps": round(float(row["fps"]), 1) if pd.notna(row["fps"]) else None,
                "cpu_busy_ms": round(float(row["cpu_busy_ms"]), 1) if pd.notna(row["cpu_busy_ms"]) else None,
                "gpu_busy_ms": round(float(row["gpu_busy_ms"]), 1) if pd.notna(row["gpu_busy_ms"]) else None,
                "cpu_temp": round(float(row["cpu_temp"]), 1) if pd.notna(row["cpu_temp"]) else None,
                "gpu_temp": round(float(row["gpu_temp"]), 1) if pd.notna(row["gpu_temp"]) else None,
                "cpu_throttled": bool(row["cpu_thermal_throttle"]),
                "gpu_throttled": bool(row["gpu_thermal_limit"]),
            })

    # --- Offline Diagnostic Rule Engine (15 Rules) ---
    diagnostics = []

    def add_rule(rule_id, category, severity, title, message):
        diagnostics.append({
            "id": rule_id,
            "category": category,
            "severity": severity,  # pass | info | warning | critical
            "title": title,
            "message": message,
        })

    # 1. Smoothness & Stutters
    if avg_fps and avg_1pct_low and avg_fps > 30:
        ratio = avg_1pct_low / avg_fps
        if ratio < 0.55:
            drop_pct = round((1 - ratio) * 100)
            add_rule(
                "LOW_1PCT_RATIO", "Smoothness", "warning", "Inconsistent Pacing",
                f"1% lows ({avg_1pct_low} FPS) are {drop_pct}% below average FPS ({avg_fps} FPS)."
            )

    if median_ft and active["frametime_ms"].notna().any():
        severe_mask = (active["frametime_ms"] > 50.0) | (active["frametime_ms"] > median_ft * 2.5)
        severe_count = int(severe_mask.sum())
        if severe_count > 0:
            add_rule(
                "SEVERE_STUTTER_SPIKE", "Smoothness", "warning", "Frametime Spikes",
                f"Detected {severe_count} heavy stutter sample(s) (worst: {max_ft} ms vs {median_ft} ms median)."
            )

        micro_pct = float((active["frametime_ms"] > median_ft * 1.6).mean() * 100.0)
        if micro_pct > 5.0:
            add_rule(
                "SUSTAINED_MICROSTUTTER", "Smoothness", "critical", "Frequent Micro-Stutters",
                f"{micro_pct:.1f}% of active frames spiked >1.6x above median frametime."
            )

    # 2. Thermals & Throttling
    if cpu_throttle_pct > 15.0:
        add_rule(
            "CPU_THERMAL_THROTTLE", "Thermals", "critical", "Severe CPU Thermal Throttling",
            f"CPU thermal throttled for {cpu_throttle_pct}% of active gameplay."
        )
    elif cpu_throttle_pct > 5.0:
        add_rule(
            "CPU_THERMAL_THROTTLE", "Thermals", "warning", "CPU Thermal Throttling",
            f"CPU thermal throttled for {cpu_throttle_pct}% of active gameplay."
        )

    if cpu_prochot_pct > 1.0:
        add_rule(
            "CPU_PROCHOT", "Thermals", "critical", "PROCHOT Triggered",
            f"IA: PROCHOT triggered for {cpu_prochot_pct}% of the session."
        )

    if gpu_thermal_pct > 2.0:
        add_rule(
            "GPU_THERMAL_THROTTLE", "Thermals", "critical", "GPU Thermal Throttling",
            f"GPU hit its thermal limit for {gpu_thermal_pct}% of active gameplay."
        )

    if (hotspot_delta is not None and hotspot_delta > 18.0) or (max_gpu_hotspot is not None and max_gpu_hotspot > 95.0):
        add_rule(
            "GPU_HOTSPOT_DELTA", "Thermals", "warning", "High GPU Hot Spot Delta",
            f"GPU Hot Spot delta is {hotspot_delta}°C (peak Hot Spot: {max_gpu_hotspot}°C). Check cooling or paste."
        )

    if (avg_cpu_temp is not None and avg_cpu_temp > 90.0) or (avg_gpu_temp is not None and avg_gpu_temp > 83.0):
        add_rule(
            "HIGH_SUSTAINED_TEMP", "Thermals", "warning", "Running Hot",
            f"Sustained temps are elevated (CPU avg {avg_cpu_temp}°C, GPU avg {avg_gpu_temp}°C)."
        )

    if cpu_throttle_pct <= 5.0 and cpu_prochot_pct <= 1.0 and gpu_thermal_pct <= 2.0:
        add_rule(
            "THERMALS_CLEAN", "Thermals", "pass", "No Thermal Throttling",
            f"Cooling held steady (CPU throttle: {cpu_throttle_pct}%, GPU thermal limit: {gpu_thermal_pct}%)."
        )

    # 3. Bottleneck & Clocks
    if avg_gpu_load is not None and avg_gpu_busy is not None and avg_cpu_busy is not None:
        if avg_gpu_load >= 90.0 and avg_gpu_busy >= avg_cpu_busy * 0.9:
            add_rule(
                "HEALTHY_GPU_BOUND", "Bottleneck", "pass", "GPU-Bound (Healthy)",
                f"GPU averaged {avg_gpu_load}% load—your GPU is being well utilized."
            )
        elif avg_gpu_load < 85.0 and avg_cpu_busy > avg_gpu_busy * 1.15:
            add_rule(
                "CPU_OR_ENGINE_BOUND", "Bottleneck", "warning", "CPU / Engine Bottleneck",
                f"GPU averaged {avg_gpu_load}% load while CPU Busy ({avg_cpu_busy} ms) exceeded GPU Busy ({avg_gpu_busy} ms)."
            )

    cpu_spike_hits = sum(
        1 for s in top_spikes
        if s["cpu_busy_ms"] is not None and s["gpu_busy_ms"] is not None and s["cpu_busy_ms"] > s["gpu_busy_ms"] * 1.5
    )
    if cpu_spike_hits > 0 and max_ft and max_ft > 30.0:
        add_rule(
            "STUTTER_CAUSE_CPU", "Bottleneck", "info", "CPU / Engine Hitches",
            f"{cpu_spike_hits} of the top {len(top_spikes)} frametime spikes were CPU/engine stalls, not GPU load."
        )

    if gpu_power_pct > 50.0 and gpu_thermal_pct < 2.0:
        add_rule(
            "GPU_POWER_LIMIT_NORMAL", "Bottleneck", "info", "Normal Power Ceiling",
            f"GPU ran at its designed power cap ({gpu_power_pct}% of session) with zero thermal pullback."
        )

    if min_gpu_clock and median_gpu_clock and min_gpu_clock < median_gpu_clock * 0.8:
        add_rule(
            "CLOCK_DROP_CHECK", "Bottleneck", "warning", "GPU Clock Instability",
            f"GPU clock dropped to {int(min_gpu_clock)} MHz (>20% below {int(median_gpu_clock)} MHz median)."
        )

    # 4. Memory
    if max_ram_load is not None and max_ram_load > 88.0:
        add_rule(
            "RAM_PRESSURE", "Memory", "warning", "High RAM Usage",
            f"Peak system RAM reached {max_ram_load}%—can trigger paging stutters."
        )

    if max_vram_pct is not None and max_vram_pct > 92.0:
        add_rule(
            "VRAM_SATURATION", "Memory", "warning", "VRAM Near Limit",
            f"Peak VRAM hit {max_vram_pct}% ({int(max_vram_mb or 0)} MB). Lowering textures may smooth traversal."
        )

    # --- Time Series for ECharts ---
    def to_list(series, digits=1):
        return [None if pd.isna(v) else round(float(v), digits) for v in series]

    series = {
        "time": clean["time_label"].tolist(),
        "fps": to_list(clean["fps"]),
        "fps_1pct_low": to_list(clean["fps_1pct_low"]),
        "frametime_ms": to_list(clean["frametime_ms"]),
        "cpu_temp": to_list(clean["cpu_temp"]),
        "gpu_temp": to_list(clean["gpu_temp"]),
        "gpu_hotspot": to_list(clean["gpu_hotspot"]),
        "cpu_clock": to_list(clean["cpu_clock"], 0),
        "gpu_clock": to_list(clean["gpu_clock"], 0),
        "cpu_power": to_list(clean["cpu_power"]),
        "gpu_power": to_list(clean["gpu_power"]),
        "cpu_usage": to_list(clean["cpu_usage"]),
        "gpu_load": to_list(clean["gpu_load"]),
        "ram_load": to_list(clean["ram_load"]),
        "vram_allocated_mb": to_list(clean["vram_allocated_mb"], 0),
        "cpu_throttled": clean["cpu_thermal_throttle"].astype(int).tolist(),
        "gpu_throttled": clean["gpu_thermal_limit"].astype(int).tolist(),
    }

    return {
        "system_info": system_info,
        "meta": {
            "filename": Path(filepath).name,
            "total_rows": total_rows,
            "active_rows": len(active),
            "filtered_out_rows": total_rows - len(active),
            "polling_sec": round(polling_sec, 2),
            "matched_columns": sum(1 for v in col_map.values() if v is not None),
            "total_tracked_columns": len(col_map),
        },
        "kpis": kpis,
        "diagnostics": diagnostics,
        "top_spikes": top_spikes,
        "series": series,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python analyzer.py <path_to_hwinfo.csv>")
        sys.exit(1)

    result = analyze_csv(sys.argv[1])
    print("\n=== Game-InFo | System Info ===")
    print(json.dumps(result["system_info"], indent=2))
    print("\n=== Game-InFo | Session Meta ===")
    print(json.dumps(result["meta"], indent=2))
    print("\n=== Offline Diagnostics ===")
    for d in result["diagnostics"]:
        print(f"[{d['severity'].upper():8s}] ({d['category']}) {d['title']}: {d['message']}")