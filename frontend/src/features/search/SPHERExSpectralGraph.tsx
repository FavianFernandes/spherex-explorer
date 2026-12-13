import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Plotly from "plotly.js-basic-dist-min";
import { API_BASE_URL } from "@/api/baseUrl";
import type { components } from "@/api/schema";

type SpectrumCompareResponse = components["schemas"]["SpectrumCompareResponse"];
type EpochSpectrumBundle = components["schemas"]["EpochSpectrumBundle"];

interface PlotlyRenderer {
  react: (
    root: HTMLElement,
    data: Array<Record<string, unknown>>,
    layout: Record<string, unknown>,
    config?: Record<string, unknown>,
  ) => void;
}

const plotlyApi = Plotly as unknown as PlotlyRenderer;

export interface SPHERExSpectralGraphProps {
  ra: number | string;
  dec: number | string;
  objectId?: string;
  targetName?: string;
  isDefaultTarget?: boolean;
  pmraMasYr?: number | null;
  pmdecMasYr?: number | null;
  refEpoch?: number | null;
  apiBaseUrl?: string;
}

const LINE_COLORS = ["#38bdf8", "#f59e0b", "#10b981", "#a855f7", "#ec4899", "#06b6d4"];

function extractChannelSeries(
  ep: EpochSpectrumBundle | null | undefined,
  unitMode: "mjy_sr" | "ujy",
) {
  if (!ep) {
    return {
      x: [] as number[],
      y: [] as (number | null)[],
      err: [] as (number | null)[],
      reconX: [] as number[],
      reconY: [] as (number | null)[],
      customData: [] as Array<Array<string | number>>,
      reconCustom: [] as Array<Array<string | number>>,
      measuredCount: 0,
    };
  }
  const useUjy = unitMode === "ujy";
  const unitLabel = useUjy ? "µJy" : "MJy/sr";
  const obsLabel = ep.observation_date || ep.start_date?.slice(0, 10) || ep.epoch_id;

  const x: number[] = [];
  const y: (number | null)[] = [];
  const err: (number | null)[] = [];
  const reconX: number[] = [];
  const reconY: (number | null)[] = [];
  const customData: Array<Array<string | number>> = [];
  const reconCustom: Array<Array<string | number>> = [];
  let measuredCount = 0;

  for (const ch of ep.channels_102) {
    const lam = Number(ch.wavelength_um);
    const isDirect = Boolean(ch.directly_measured);
    const val = isDirect ? (useUjy ? ch.flux_ujy : ch.flux) : null;
    const valErr = isDirect ? (useUjy ? ch.flux_err_ujy : ch.flux_err) : null;

    x.push(lam);
    if (isDirect && val !== null && val !== undefined && Number.isFinite(Number(val))) {
      measuredCount += 1;
      y.push(Number(val));
      err.push(valErr !== null && valErr !== undefined && Number.isFinite(Number(valErr)) ? Number(valErr) : 0);
      customData.push([
        ep.epoch_id,
        obsLabel,
        ch.detector,
        valErr !== null && valErr !== undefined ? `± ${Number(valErr).toFixed(useUjy ? 1 : 4)} ${unitLabel}` : "N/A",
        `Directly measured (${ch.n_exposures} exp)`,
      ]);
    } else {
      y.push(null);
      err.push(null);
      customData.push([ep.epoch_id, obsLabel, ch.detector, "—", "Unmeasured gap"]);
    }

    const rVal = useUjy ? ch.reconstructed_flux_ujy : ch.reconstructed_flux;
    reconX.push(lam);
    if (ch.reconstructed && rVal !== null && rVal !== undefined && Number.isFinite(Number(rVal))) {
      reconY.push(Number(rVal));
      reconCustom.push([ep.epoch_id, obsLabel, ch.detector, "N/A", "Model-assisted interpolation (NOT directly measured)"]);
    } else if (isDirect && val !== null && val !== undefined) {
      reconY.push(Number(val));
      reconCustom.push([ep.epoch_id, obsLabel, ch.detector, "Anchor", "Directly measured anchor"]);
    } else {
      reconY.push(null);
      reconCustom.push([ep.epoch_id, obsLabel, ch.detector, "—", "Gap"]);
    }
  }

  return { x, y, err, reconX, reconY, customData, reconCustom, measuredCount };
}

export const SPHERExSpectralGraph: React.FC<SPHERExSpectralGraphProps> = ({
  ra,
  dec,
  objectId,
  targetName,
  isDefaultTarget = false,
  pmraMasYr = null,
  pmdecMasYr = null,
  refEpoch = null,
  apiBaseUrl = API_BASE_URL,
}) => {
  const baseUrl = apiBaseUrl.replace(/\/$/, "");
  const raNum = Number(ra);
  const decNum = Number(dec);
  const hasCoords = Number.isFinite(raNum) && Number.isFinite(decNum);

  const [fluxUnitMode, setFluxUnitMode] = useState<"mjy_sr" | "ujy">("ujy");
  const [includeRecon, setIncludeRecon] = useState<boolean>(false);

  const selectionKey = hasCoords
    ? `${raNum.toFixed(6)}|${decNum.toFixed(6)}|${objectId ?? ""}|${pmraMasYr ?? ""}|${pmdecMasYr ?? ""}`
    : "";

  const [epochUI, setEpochUI] = useState<{
    key: string;
    singleEpoch: string;
    comparedEpochs: string[];
    hiddenEpochs: Record<string, boolean>;
    diffEarlyEpoch: string;
    diffLateEpoch: string;
    epochToAdd: string;
  }>({
    key: "",
    singleEpoch: "",
    comparedEpochs: [],
    hiddenEpochs: {},
    diffEarlyEpoch: "",
    diffLateEpoch: "",
    epochToAdd: "",
  });

  const singleChartRef = useRef<HTMLDivElement | null>(null);
  const compareChartRef = useRef<HTMLDivElement | null>(null);
  const diffChartRef = useRef<HTMLDivElement | null>(null);

  const { data, isPending, isFetching, error } = useQuery<SpectrumCompareResponse, Error>({
    queryKey: [
      "spectra-compare",
      raNum.toFixed(6),
      decNum.toFixed(6),
      objectId ?? null,
      pmraMasYr ?? null,
      pmdecMasYr ?? null,
      refEpoch ?? null,
      includeRecon,
      fluxUnitMode,
      baseUrl,
    ],
    enabled: hasCoords,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${baseUrl}/api/spectra/compare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          ra: raNum,
          dec: decNum,
          object_id: objectId ?? null,
          pmra_mas_yr: pmraMasYr ?? null,
          pmdec_mas_yr: pmdecMasYr ?? null,
          ref_epoch: refEpoch ?? null,
          include_model_reconstruction: includeRecon,
          flux_unit_mode: fluxUnitMode,
          max_exposures_per_epoch: 24,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `Spectrum request failed (HTTP ${res.status})`);
      }
      return (await res.json()) as SpectrumCompareResponse;
    },
  });

  const availEpochs = useMemo(() => data?.available_epochs ?? [], [data]);
  const selectedSingleEpoch =
    epochUI.key === selectionKey && availEpochs.includes(epochUI.singleEpoch)
      ? epochUI.singleEpoch
      : availEpochs[0] ?? "";
  const comparedEpochs = useMemo(
    () =>
      epochUI.key === selectionKey && epochUI.comparedEpochs.length > 0
        ? epochUI.comparedEpochs.filter((e) => availEpochs.includes(e))
        : availEpochs,
    [epochUI.key, epochUI.comparedEpochs, selectionKey, availEpochs],
  );
  const hiddenEpochs = useMemo(
    () => (epochUI.key === selectionKey ? epochUI.hiddenEpochs : {}),
    [epochUI.key, epochUI.hiddenEpochs, selectionKey],
  );
  const diffEarlyEpoch =
    epochUI.key === selectionKey && availEpochs.includes(epochUI.diffEarlyEpoch)
      ? epochUI.diffEarlyEpoch
      : availEpochs[0] ?? "";
  const diffLateEpoch =
    epochUI.key === selectionKey && availEpochs.includes(epochUI.diffLateEpoch)
      ? epochUI.diffLateEpoch
      : availEpochs[availEpochs.length - 1] ?? availEpochs[0] ?? "";
  const epochToAdd =
    epochUI.key === selectionKey && availEpochs.includes(epochUI.epochToAdd)
      ? epochUI.epochToAdd
      : availEpochs[0] ?? "";

  const updateEpochUI = (patch: Partial<typeof epochUI>) => {
    setEpochUI((prev) => ({
      key: selectionKey,
      singleEpoch: prev.key === selectionKey ? prev.singleEpoch : availEpochs[0] ?? "",
      comparedEpochs: prev.key === selectionKey ? prev.comparedEpochs : availEpochs,
      hiddenEpochs: prev.key === selectionKey ? prev.hiddenEpochs : {},
      diffEarlyEpoch: prev.key === selectionKey ? prev.diffEarlyEpoch : availEpochs[0] ?? "",
      diffLateEpoch:
        prev.key === selectionKey ? prev.diffLateEpoch : availEpochs[availEpochs.length - 1] ?? availEpochs[0] ?? "",
      epochToAdd: prev.key === selectionKey ? prev.epochToAdd : availEpochs[0] ?? "",
      ...patch,
    }));
  };

  const epochMap = useMemo(() => {
    const map: Record<string, EpochSpectrumBundle> = {};
    for (const ep of data?.epoch_spectra || []) map[ep.epoch_id] = ep;
    return map;
  }, [data]);

  const objectDisplayLabel =
    targetName || data?.object_id || objectId || `SPX-${raNum.toFixed(5)}${decNum >= 0 ? "+" : ""}${decNum.toFixed(5)}`;
  const activeUnitLabel = fluxUnitMode === "ujy" ? "µJy (aperture flux)" : "MJy/sr (surface brightness)";

  // Compute summary metadata across currently loaded data
  const summaryStats = useMemo(() => {
    if (!data) return null;
    let minLam = Infinity;
    let maxLam = -Infinity;
    const directChannels = new Set<number>();
    let totalRaw = 0;
    for (const ep of data.epoch_spectra) {
      totalRaw += ep.n_observations_used ?? ep.raw_points.length;
      for (const ch of ep.channels_102) {
        if (ch.directly_measured) {
          directChannels.add(ch.channel);
          minLam = Math.min(minLam, Number(ch.wavelength_um));
          maxLam = Math.max(maxLam, Number(ch.wavelength_um));
        }
      }
    }
    return {
      nMeasuredChannels: directChannels.size,
      totalRawObs: totalRaw,
      waveRange:
        Number.isFinite(minLam) && Number.isFinite(maxLam)
          ? `${minLam.toFixed(3)} – ${maxLam.toFixed(3)} µm`
          : "None measured",
    };
  }, [data]);

  const [viewMode, setViewMode] = useState<"interactive" | "publication">("interactive");

  // Plotly Graph 1: Individual Spectrum
  useEffect(() => {
    if (viewMode !== "interactive" || !singleChartRef.current || !data) return;
    const ep = epochMap[selectedSingleEpoch] || data.epoch_spectra?.[0];
    if (!ep) return;
    const s = extractChannelSeries(ep, fluxUnitMode);

    const traces: Array<Record<string, unknown>> = [
      {
        x: s.x,
        y: s.y,
        customdata: s.customData,
        error_y: {
          type: "data",
          array: s.err,
          visible: true,
          color: "#7dd3fc",
          thickness: 1.2,
          width: 3,
        },
        type: "scatter",
        mode: "lines+markers",
        connectgaps: false,
        name: `${ep.epoch_id} (${ep.observation_date ?? ""}) [${s.measuredCount}/102 measured]`,
        line: { color: "#38bdf8", width: 2 },
        marker: { size: 6, color: "#38bdf8", symbol: "circle" },
        hovertemplate:
          `<b>${objectDisplayLabel}</b><br>` +
          `Epoch: %{customdata[0]} (%{customdata[1]}) · %{customdata[2]}<br>` +
          `λ: %{x:.4f} µm<br>` +
          `Flux: %{y:.4f} ${fluxUnitMode === "ujy" ? "µJy" : "MJy/sr"} (%{customdata[3]})<br>` +
          `<i>%{customdata[4]}</i><extra></extra>`,
      },
    ];

    if (includeRecon && ep.channels_102.some((c) => c.reconstructed)) {
      traces.push({
        x: s.reconX,
        y: s.reconY,
        customdata: s.reconCustom,
        type: "scatter",
        mode: "lines+markers",
        connectgaps: false,
        name: `${ep.epoch_id} model-assisted interpolation (not measured)`,
        line: { color: "#94a3b8", width: 1.3, dash: "dot" },
        marker: { size: 5, color: "#94a3b8", symbol: "diamond-open" },
        hovertemplate:
          `<b>${objectDisplayLabel}</b><br>` +
          `Epoch: %{customdata[0]} · %{customdata[2]}<br>` +
          `λ: %{x:.4f} µm · Value: %{y:.4f}<br>` +
          `<i>%{customdata[4]}</i><extra></extra>`,
      });
    }

    plotlyApi.react(
      singleChartRef.current,
      traces,
      {
        title: {
          text: `Graph 1: Individual Spectrum · ${ep.epoch_id} (${s.measuredCount} of 102 channels directly measured)`,
          font: { color: "#f8fafc", size: 13 },
        },
        paper_bgcolor: "#0f172a",
        plot_bgcolor: "#0f172a",
        margin: { t: 44, r: 24, b: 48, l: 68 },
        xaxis: { title: "Wavelength (µm)", color: "#cbd5e1", gridcolor: "#1e293b", range: [0.72, 5.05] },
        yaxis: { title: activeUnitLabel, color: "#cbd5e1", gridcolor: "#1e293b" },
        legend: { font: { color: "#e2e8f0" }, orientation: "h", y: -0.22 },
      },
      { responsive: true, displaylogo: false },
    );
  }, [viewMode, data, epochMap, selectedSingleEpoch, fluxUnitMode, includeRecon, objectDisplayLabel, activeUnitLabel]);

  // Plotly Graph 2: Multi-Epoch Spectral Comparison
  useEffect(() => {
    if (viewMode !== "interactive" || !compareChartRef.current || !data) return;
    const traces = comparedEpochs
      .filter((eid) => !hiddenEpochs[eid] && epochMap[eid])
      .map((eid, idx) => {
        const ep = epochMap[eid];
        const s = extractChannelSeries(ep, fluxUnitMode);
        const color = LINE_COLORS[idx % LINE_COLORS.length];
        return {
          x: s.x,
          y: s.y,
          customdata: s.customData,
          error_y: {
            type: "data",
            array: s.err,
            visible: true,
            color,
            thickness: 1,
            width: 2,
          },
          type: "scatter",
          mode: "lines+markers",
          connectgaps: false,
          name: `${ep.epoch_id} (${ep.observation_date ?? ""}) [${s.measuredCount}/102]`,
          line: { color, width: 2 },
          marker: { size: 5, color },
          hovertemplate:
            `<b>${objectDisplayLabel}</b><br>` +
            `Epoch: %{customdata[0]} (%{customdata[1]}) · %{customdata[2]}<br>` +
            `λ: %{x:.4f} µm<br>` +
            `Flux: %{y:.4f} ${fluxUnitMode === "ujy" ? "µJy" : "MJy/sr"} (%{customdata[3]})<br>` +
            `<i>%{customdata[4]}</i><extra></extra>`,
        };
      });

    plotlyApi.react(
      compareChartRef.current,
      traces,
      {
        title: {
          text: `Graph 2: Multi-Epoch Spectral Comparison (${traces.length} Periods)`,
          font: { color: "#f8fafc", size: 13 },
        },
        paper_bgcolor: "#0f172a",
        plot_bgcolor: "#0f172a",
        margin: { t: 44, r: 24, b: 48, l: 68 },
        xaxis: { title: "Wavelength (µm)", color: "#cbd5e1", gridcolor: "#1e293b", range: [0.72, 5.05] },
        yaxis: { title: activeUnitLabel, color: "#cbd5e1", gridcolor: "#1e293b" },
        legend: { font: { color: "#e2e8f0" }, orientation: "h", y: -0.22 },
      },
      { responsive: true, displaylogo: false },
    );
  }, [viewMode, data, epochMap, comparedEpochs, hiddenEpochs, fluxUnitMode, objectDisplayLabel, activeUnitLabel]);

  // Plotly Graph 3: Difference Spectrum (Delta F = Later - Earlier over comparable directly measured channels only)
  const comparableCount = useMemo(() => {
    if (!data) return 0;
    const earlyEp = epochMap[diffEarlyEpoch] || data.earlier_epoch;
    const lateEp = epochMap[diffLateEpoch] || data.later_epoch;
    if (!earlyEp || !lateEp) return 0;
    let cnt = 0;
    const len = Math.min(earlyEp.channels_102.length, lateEp.channels_102.length);
    for (let i = 0; i < len; i++) {
      const cE = earlyEp.channels_102[i];
      const cL = lateEp.channels_102[i];
      if (cE.directly_measured && cL.directly_measured && cE.flux != null && cL.flux != null) {
        cnt += 1;
      }
    }
    return cnt;
  }, [data, epochMap, diffEarlyEpoch, diffLateEpoch]);

  useEffect(() => {
    if (viewMode !== "interactive" || !diffChartRef.current || !data) return;
    const earlyEp = epochMap[diffEarlyEpoch] || data.earlier_epoch;
    const lateEp = epochMap[diffLateEpoch] || data.later_epoch;
    if (!earlyEp || !lateEp) return;

    const useUjy = fluxUnitMode === "ujy";
    const unitShort = useUjy ? "µJy" : "MJy/sr";
    const diffX: number[] = [];
    const diffY: (number | null)[] = [];
    const diffErr: (number | null)[] = [];
    const custom: Array<Array<string | number>> = [];

    const len = Math.min(earlyEp.channels_102.length, lateEp.channels_102.length);
    for (let i = 0; i < len; i++) {
      const cE = earlyEp.channels_102[i];
      const cL = lateEp.channels_102[i];
      const vE = useUjy ? cE.flux_ujy : cE.flux;
      const vL = useUjy ? cL.flux_ujy : cL.flux;
      const eE = useUjy ? cE.flux_err_ujy : cE.flux_err;
      const eL = useUjy ? cL.flux_err_ujy : cL.flux_err;
      diffX.push(Number(cE.wavelength_um));
      if (
        cE.directly_measured &&
        cL.directly_measured &&
        vE != null &&
        vL != null &&
        Number.isFinite(Number(vE)) &&
        Number.isFinite(Number(vL))
      ) {
        const df = Number(vL) - Number(vE);
        const de = Math.hypot(Number(eE ?? 0), Number(eL ?? 0));
        diffY.push(Number(df.toFixed(useUjy ? 3 : 5)));
        diffErr.push(Number(de.toFixed(useUjy ? 3 : 5)));
        custom.push([
          `${lateEp.epoch_id} − ${earlyEp.epoch_id}`,
          cE.detector,
          `± ${de.toFixed(useUjy ? 1 : 4)} ${unitShort}`,
          "Comparable directly measured channels",
        ]);
      } else {
        diffY.push(null);
        diffErr.push(null);
        custom.push([`${lateEp.epoch_id} − ${earlyEp.epoch_id}`, cE.detector, "—", "Not comparable"]);
      }
    }

    plotlyApi.react(
      diffChartRef.current,
      [
        {
          x: diffX,
          y: diffY,
          customdata: custom,
          error_y: {
            type: "data",
            array: diffErr,
            visible: true,
            color: "#94a3b8",
            thickness: 1.1,
            width: 3,
          },
          type: "scatter",
          mode: "lines+markers",
          connectgaps: false,
          name: `${lateEp.epoch_id} − ${earlyEp.epoch_id}`,
          line: { color: "#10b981", width: 2 },
          marker: {
            size: 6,
            color: diffY.map((v) => (v == null ? "#64748b" : v >= 0 ? "#ef4444" : "#38bdf8")),
          },
          hovertemplate:
            `<b>${objectDisplayLabel}</b><br>` +
            `%{customdata[0]} · %{customdata[1]}<br>` +
            `λ: %{x:.4f} µm<br>` +
            `ΔF: %{y:+.4f} ${unitShort} (%{customdata[2]})<br>` +
            `<i>%{customdata[3]}</i><extra></extra>`,
        },
      ],
      {
        title: {
          text: `Graph 3: Difference Spectrum (${lateEp.epoch_id} minus ${earlyEp.epoch_id}) · ${comparableCount} comparable channels`,
          font: { color: "#f8fafc", size: 13 },
        },
        paper_bgcolor: "#0f172a",
        plot_bgcolor: "#0f172a",
        margin: { t: 44, r: 24, b: 48, l: 68 },
        xaxis: { title: "Wavelength (µm)", color: "#cbd5e1", gridcolor: "#1e293b", range: [0.72, 5.05] },
        yaxis: {
          title: `Δ Flux (${unitShort})`,
          color: "#cbd5e1",
          gridcolor: "#1e293b",
          zeroline: true,
          zerolinecolor: "#64748b",
        },
        legend: { font: { color: "#e2e8f0" } },
      },
      { responsive: true, displaylogo: false },
    );
  }, [viewMode, data, epochMap, diffEarlyEpoch, diffLateEpoch, fluxUnitMode, objectDisplayLabel, comparableCount]);

  const resolveUrl = (url?: string | null) => {
    if (!url) return "";
    if (url.startsWith("http://") || url.startsWith("https://")) return url;
    return `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`;
  };

  const singleEp = epochMap[selectedSingleEpoch] || data?.epoch_spectra?.[0];
  const singleDirectCount = singleEp?.directly_measured_count ?? (singleEp ? extractChannelSeries(singleEp, fluxUnitMode).measuredCount : 0);

  return (
    <div className="rounded-2xl border border-observatory-border bg-[#0b1020] p-4 sm:p-5 text-slate-200 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-heading text-base sm:text-lg font-bold text-observatory-cyan">
              SPHEREx 102-Band Spectral Analysis · {objectDisplayLabel}
            </h2>
            {isDefaultTarget && (
              <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                Original search default (no object selected)
              </span>
            )}
            {isFetching && !isPending && (
              <span className="text-[11px] text-cyan-300 animate-pulse">Updating…</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Direct aperture spectrophotometry across SPHEREx LVF detectors (0.75 – 5.00 µm). Missing channels remain gaps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700 bg-[#0f172a] overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setFluxUnitMode("ujy")}
              className={`px-2.5 py-1 font-medium ${fluxUnitMode === "ujy" ? "bg-cyan-600 text-white" : "text-slate-400 hover:text-white"}`}
            >
              µJy (Flux)
            </button>
            <button
              type="button"
              onClick={() => setFluxUnitMode("mjy_sr")}
              className={`px-2.5 py-1 font-medium ${fluxUnitMode === "mjy_sr" ? "bg-cyan-600 text-white" : "text-slate-400 hover:text-white"}`}
            >
              MJy/sr (SB)
            </button>
          </div>

          <div className="inline-flex rounded-lg border border-slate-700 bg-[#0f172a] overflow-hidden text-xs">
            <button
              type="button"
              onClick={() => setViewMode("interactive")}
              className={`px-2.5 py-1 font-medium ${viewMode === "interactive" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"}`}
            >
              Interactive Charts
            </button>
            <button
              type="button"
              onClick={() => setViewMode("publication")}
              className={`px-2.5 py-1 font-medium ${viewMode === "publication" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-white"}`}
            >
              Publication PNG
            </button>
          </div>

          <button
            type="button"
            onClick={() => updateEpochUI({
              singleEpoch: availEpochs[0] ?? "",
              comparedEpochs: availEpochs,
              hiddenEpochs: {},
              diffEarlyEpoch: availEpochs[0] ?? "",
              diffLateEpoch: availEpochs[availEpochs.length - 1] ?? availEpochs[0] ?? "",
            })}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-200 hover:text-white"
          >
            Reset Graphs
          </button>
        </div>
      </div>

      {isPending && (
        <div className="rounded-lg bg-[#0f172a] p-6 text-center text-sm text-cyan-300">
          Extracting aperture-calibrated SPHEREx photometry for {objectDisplayLabel}…
        </div>
      )}

      {error && !isPending && (
        <div className="rounded-lg border border-red-500/60 bg-red-950/30 p-3 text-xs text-red-200">
          <strong>Spectroscopy Error:</strong> {error.message}
        </div>
      )}

      {data && summaryStats && !isPending && (
        <>
          {/* Compact Source & Provenance Summary Banner */}
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 rounded-xl border border-slate-800 bg-[#0f172a] p-3 text-[11px]">
            <div>
              <p className="text-slate-400">Selected Object</p>
              <p className="font-mono font-semibold text-white truncate" title={objectDisplayLabel}>
                {objectDisplayLabel}
              </p>
            </div>
            <div>
              <p className="text-slate-400">Coordinates (ICRS)</p>
              <p className="font-mono text-cyan-300">
                {data.ra_deg.toFixed(5)}°, {data.dec_deg.toFixed(5)}°
              </p>
            </div>
            <div>
              <p className="text-slate-400">Measured Coverage</p>
              <p className="font-mono font-semibold text-emerald-300">
                {singleDirectCount} of 102 (epoch) · {summaryStats.nMeasuredChannels} unique
              </p>
            </div>
            <div>
              <p className="text-slate-400">Wavelength Span</p>
              <p className="font-mono text-white">{summaryStats.waveRange}</p>
            </div>
            <div>
              <p className="text-slate-400">Data Origin</p>
              <p className={`font-medium truncate ${data.data_origin?.includes("Synthetic") ? "text-amber-300" : "text-slate-200"}`} title={data.data_origin}>
                {data.data_origin}
              </p>
            </div>
            <div>
              <p className="text-slate-400">Units</p>
              <p className="font-mono text-slate-200">{activeUnitLabel}</p>
            </div>
          </div>

          {data.insufficient_coverage && (
            <div className="rounded-xl border border-amber-500/50 bg-amber-950/30 p-4 text-sm text-amber-200">
              {data.insufficient_coverage_message || "Insufficient spectral coverage for this object."}
            </div>
          )}

          {/* Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0f172a] px-3 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5">
                <span className="text-slate-400">Period:</span>
                <select
                  value={selectedSingleEpoch}
                  onChange={(e) => updateEpochUI({ singleEpoch: e.target.value })}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
                >
                  {data.epoch_spectra.map((ep) => (
                    <option key={ep.epoch_id} value={ep.epoch_id}>
                      {ep.epoch_id} ({ep.observation_date ?? ""})
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">Compare:</span>
                {comparedEpochs.map((eid) => (
                  <span
                    key={eid}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2 py-0.5"
                  >
                    <input
                      type="checkbox"
                      checked={!hiddenEpochs[eid]}
                      onChange={() =>
                        updateEpochUI({ hiddenEpochs: { ...hiddenEpochs, [eid]: !hiddenEpochs[eid] } })
                      }
                    />
                    <span>{eid}</span>
                    <button
                      type="button"
                      onClick={() => updateEpochUI({ comparedEpochs: comparedEpochs.filter((x) => x !== eid) })}
                      className="text-red-300 font-bold"
                    >
                      &times;
                    </button>
                  </span>
                ))}
                <select
                  value={epochToAdd}
                  onChange={(e) => updateEpochUI({ epochToAdd: e.target.value })}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
                >
                  {data.epoch_spectra.map((ep) => (
                    <option key={ep.epoch_id} value={ep.epoch_id}>{ep.epoch_id}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    !comparedEpochs.includes(epochToAdd) &&
                    updateEpochUI({ comparedEpochs: [...comparedEpochs, epochToAdd] })
                  }
                  className="rounded bg-sky-600 px-2.5 py-1 text-white"
                >
                  + Add
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-slate-400">Delta:</span>
                <select
                  value={diffLateEpoch}
                  onChange={(e) => updateEpochUI({ diffLateEpoch: e.target.value })}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
                >
                  {data.epoch_spectra.map((ep) => (
                    <option key={ep.epoch_id} value={ep.epoch_id}>Later: {ep.epoch_id}</option>
                  ))}
                </select>
                <span className="text-slate-400">−</span>
                <select
                  value={diffEarlyEpoch}
                  onChange={(e) => updateEpochUI({ diffEarlyEpoch: e.target.value })}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
                >
                  {data.epoch_spectra.map((ep) => (
                    <option key={ep.epoch_id} value={ep.epoch_id}>Earlier: {ep.epoch_id}</option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeRecon}
                onChange={(e) => setIncludeRecon(e.target.checked)}
              />
              Model-assisted interpolation (not directly measured)
            </label>
          </div>

          {viewMode === "publication" ? (
            <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-4 text-center space-y-3">
              <p className="text-xs text-slate-400">
                Publication-grade SPHEREx plot of directly measured channels (no interpolated curve filling):
              </p>
              <img
                src={resolveUrl(data.spectrum_png_url)}
                alt="NASA SPHEREx 102-Band Multi-Epoch Spectrum"
                className="mx-auto max-h-[540px] max-w-full rounded object-contain"
              />
              <a
                href={resolveUrl(data.spectrum_png_url)}
                download={`SPHEREx_Spectrum_${objectDisplayLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}.png`}
                className="inline-block rounded bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white"
              >
                Download PNG
              </a>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3 space-y-2">
                <p className="text-xs text-slate-300">
                  <strong>Graph 1 — Individual Spectrum:</strong> Shows how bright the selected object is at different infrared wavelengths during the selected observation period.
                </p>
                <div ref={singleChartRef} style={{ width: "100%", height: 290 }} />
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3 space-y-2">
                <p className="text-xs text-slate-300">
                  <strong>Graph 2 — Multi-Epoch Spectral Comparison:</strong> Compares the infrared spectrum of the same selected object across different observation periods.
                </p>
                <div ref={compareChartRef} style={{ width: "100%", height: 290 }} />
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#0f172a] p-3 space-y-2">
                <p className="text-xs text-slate-300">
                  <strong>Graph 3 — Difference Spectrum:</strong> Shows how the selected object&apos;s brightness changed at comparable wavelengths between two observation periods ({" "}
                  <code>ΔF = Later − Earlier</code>).
                </p>
                <div ref={diffChartRef} style={{ width: "100%", height: 270 }} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default SPHERExSpectralGraph;
