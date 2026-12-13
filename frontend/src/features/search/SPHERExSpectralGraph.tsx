import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Plotly from "plotly.js-basic-dist-min";
import { API_BASE_URL } from "@/api/baseUrl";
import type { components } from "@/api/schema";

type SpectrumCompareResponse = components["schemas"]["SpectrumCompareResponse"];
type EpochSpectrumBundle = components["schemas"]["EpochSpectrumBundle"];

interface PlotlyRenderer {
  purge?: (root: HTMLElement) => void;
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

type UnitMode = "mjy_sr" | "ujy";

function spectrumSeries(ep: EpochSpectrumBundle, unit: UnitMode, earlier?: EpochSpectrumBundle) {
  const previous = new Map(earlier?.channels_102.map(ch => [ch.channel, ch]));
  const samples = ep.channels_102.map(ch => {
    const prev = previous.get(ch.channel);
    const value = unit === "ujy" ? ch.flux_ujy : ch.flux;
    const err = unit === "ujy" ? ch.flux_err_ujy : ch.flux_err;
    const baseline = unit === "ujy" ? prev?.flux_ujy : prev?.flux;
    const baselineErr = unit === "ujy" ? prev?.flux_err_ujy : prev?.flux_err;
    if (!ch.directly_measured || value == null || !Number.isFinite(value)) return null;
    if (!earlier) return { value, err };
    if (!prev?.directly_measured || prev.wavelength_um !== ch.wavelength_um ||
        baseline == null || !Number.isFinite(baseline)) return null;
    return { value: value - baseline, err: err == null || baselineErr == null ? null : Math.hypot(err, baselineErr) };
  });
  return {
    x: ep.channels_102.map(ch => ch.wavelength_um),
    y: samples.map(point => point?.value ?? null),
    errors: samples.map(point => point?.err ?? null),
    count: samples.filter(Boolean).length,
  };
}

// A separate dashed guide joins only the endpoints of internal gaps.
// It never adds samples to the source arrays or to a difference calculation.
function gapGuide(series: ReturnType<typeof spectrumSeries>, color: string, group: string) {
  const x: (number | null)[] = [];
  const y: (number | null)[] = [];
  let last = -1;
  series.y.forEach((value, i) => {
    if (value == null) return;
    if (last >= 0 && i > last + 1) {
      x.push(series.x[last], series.x[i], null);
      y.push(series.y[last], value, null);
    }
    last = i;
  });
  return x.length ? [{
    x, y, type: "scatter", mode: "lines", connectgaps: false, hoverinfo: "skip",
    name: "Interpolated guide", legendgroup: group, showlegend: false,
    line: { color, width: 1.8, dash: "dash" },
  }] : [];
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

  const [fluxUnitMode, setFluxUnitMode] = useState<UnitMode>("mjy_sr");
  const [showGuide, setShowGuide] = useState(true);
  const [showErrors, setShowErrors] = useState(false);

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
      fluxUnitMode,
      baseUrl,
    ],
    enabled: hasCoords,
    staleTime: 60_000,
    retry: false,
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
          include_model_reconstruction: false,
          use_demo_fixture: false,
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
      epochUI.key === selectionKey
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
  const activeUnitLabel = fluxUnitMode === "ujy" ? "Flux (µJy)" : "Surface brightness (MJy/sr)";

  const summaryStats = useMemo(() => {
    if (!data) return null;
    const channels = data.epoch_spectra.flatMap(ep => ep.channels_102.filter(ch => ch.directly_measured));
    return { nMeasuredChannels: new Set(channels.map(ch => ch.channel)).size };
  }, [data]);

  const [viewMode, setViewMode] = useState<"interactive" | "publication">("interactive");

  const singleEp = epochMap[selectedSingleEpoch];
  const earlyEp = epochMap[diffEarlyEpoch];
  const lateEp = epochMap[diffLateEpoch];
  const singleSeries = useMemo(() => singleEp && spectrumSeries(singleEp, fluxUnitMode), [singleEp, fluxUnitMode]);
  const singleDirectCount = singleSeries?.count ?? 0;
  const comparison = useMemo(() => comparedEpochs.flatMap(eid => {
    const ep = epochMap[eid];
    if (!ep || hiddenEpochs[eid]) return [];
    const series = spectrumSeries(ep, fluxUnitMode);
    return series.count ? [{ ep, series }] : [];
  }), [comparedEpochs, hiddenEpochs, epochMap, fluxUnitMode]);
  const difference = useMemo(() => {
    if (!earlyEp || !lateEp || availEpochs.indexOf(diffLateEpoch) <= availEpochs.indexOf(diffEarlyEpoch)) return null;
    return spectrumSeries(lateEp, fluxUnitMode, earlyEp);
  }, [earlyEp, lateEp, availEpochs, diffEarlyEpoch, diffLateEpoch, fluxUnitMode]);

  useEffect(() => {
    if (viewMode !== "interactive" || !data || data.insufficient_coverage) return;
    const unit = fluxUnitMode === "ujy" ? "µJy" : "MJy/sr";
    const origin = /synthetic|demo/i.test(data.data_origin ?? "") ? data.data_origin : "Measured";
    const roots: HTMLElement[] = [];
    function traces(series: ReturnType<typeof spectrumSeries>, name: string, color: string, size = 5) {
      return [{
        x: series.x, y: series.y, customdata: series.errors.map(v => v == null ? "" : " ± " + v.toFixed(4)),
        error_y: { type: "data", array: series.errors, visible: showErrors, color, thickness: 1, width: 2 },
        type: "scatter", mode: "lines+markers", connectgaps: false, name, legendgroup: name,
        line: { color, width: 2 }, marker: { size, color },
        hovertemplate: `<b>${objectDisplayLabel}</b><br>${name}<br>λ: %{x:.4f} µm<br>%{y:.4f}%{customdata} ${unit}<br>${origin}<extra></extra>`,
      }, ...(showGuide ? gapGuide(series, color, name) : [])];
    }
    function draw(root: HTMLDivElement | null, lines: Array<Record<string, unknown>>, title: string, multi = false, delta = false) {
      if (!root) return;
      roots.push(root);
      const axis = { color: "#cbd5e1", gridcolor: "#1e293b", automargin: true };
      plotlyApi.react(root, lines, {
        title: { text: title, font: { color: "#f8fafc", size: 13 } },
        paper_bgcolor: "#0f172a", plot_bgcolor: "#0f172a",
        margin: { t: 46, r: 20, b: 44, l: 64 },
        xaxis: { ...axis, title: { text: "Wavelength (µm)" }, range: [0.72, 5.05] },
        yaxis: { ...axis, title: { text: delta ? "Δ " + activeUnitLabel : activeUnitLabel }, zeroline: delta, zerolinecolor: "#64748b" },
        showlegend: multi, legend: { font: { color: "#e2e8f0", size: 11 }, orientation: "h", y: -0.28 },
      }, { responsive: true, displaylogo: false });
    }
    if (singleSeries?.count) {
      draw(singleChartRef.current, traces(singleSeries, selectedSingleEpoch, LINE_COLORS[0]),
        `Graph 1: Individual Spectrum · ${selectedSingleEpoch}`);
    }
    if (comparison.length) {
      draw(compareChartRef.current, comparison.flatMap(({ ep, series }) =>
        traces(series, ep.epoch_id, LINE_COLORS[availEpochs.indexOf(ep.epoch_id) % LINE_COLORS.length], 4)),
        "Graph 2: Multi-Epoch Spectral Comparison", true);
    }
    if (difference?.count) {
      const pair = `${diffLateEpoch} − ${diffEarlyEpoch}`;
      draw(diffChartRef.current, traces(difference, pair, "#10b981"), `Graph 3: Difference Spectrum · ${pair}`, false, true);
    }
    return () => { for (const root of roots) plotlyApi.purge?.(root); };
  }, [viewMode, data, fluxUnitMode, activeUnitLabel, objectDisplayLabel, singleSeries, selectedSingleEpoch,
      comparison, availEpochs, difference, diffEarlyEpoch, diffLateEpoch, showErrors, showGuide]);

  const resolveUrl = (url?: string | null) => {
    if (!url) return "";
    if (url.startsWith("http://") || url.startsWith("https://")) return url;
    return `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`;
  };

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
            Brightness by infrared wavelength · 0.75 to 5.00 µm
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
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300">
            <span className="font-mono text-cyan-300">RA {data.ra_deg.toFixed(6)}° · Dec {data.dec_deg.toFixed(6)}°</span>
            <span>{singleDirectCount} of 102 (epoch) · {summaryStats.nMeasuredChannels} unique channels</span>
            <span className={/synthetic|demo/i.test(data.data_origin ?? "") ? "text-amber-300 font-semibold" : "text-slate-400"}>
              {data.data_origin}
            </span>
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
                <span className="text-slate-400">Single Epoch:</span>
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
                <span className="text-slate-400">Compare Epochs:</span>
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
                <span className="text-slate-400">Difference Pair:</span>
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
                checked={showGuide}
                onChange={(e) => setShowGuide(e.target.checked)}
              />
              Dashed lines: interpolation only
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input type="checkbox" checked={showErrors} onChange={(e) => setShowErrors(e.target.checked)} />
              Error bars
            </label>
          </div>

          {data.insufficient_coverage ? null : viewMode === "publication" ? (
            <div className="rounded-lg border border-slate-800 bg-[#0f172a] p-4 text-center space-y-3">
              <p className="text-xs text-slate-400">
                All epochs, without interpolation. The difference uses the first and last epochs when available.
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
              {singleDirectCount ? (
                <div ref={singleChartRef} className="rounded-xl overflow-hidden" style={{ width: "100%", height: 280 }} />
              ) : <p className="text-sm text-slate-300">Individual spectrum: no usable samples for this epoch.</p>}
              {comparison.length ? (
                <div ref={compareChartRef} className="rounded-xl overflow-hidden" style={{ width: "100%", height: 280 }} />
              ) : <p className="text-sm text-slate-300">Comparison: select an epoch with available samples.</p>}
              {difference?.count ? (
                <div ref={diffChartRef} className="rounded-xl overflow-hidden" style={{ width: "100%", height: 260 }} />
              ) : (
                <p className="rounded-xl bg-[#0f172a] p-4 text-sm text-slate-300">
                  Difference spectrum: {!difference
                    ? "choose two different epochs in chronological order."
                    : "these epochs have no shared measured wavelengths. Try another pair."}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default SPHERExSpectralGraph;
