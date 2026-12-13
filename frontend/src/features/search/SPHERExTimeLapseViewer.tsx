import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API_BASE_URL } from "@/api/baseUrl";
import type { SelectedObjectState } from "./selectedObject";
import { pixelToWorldTan, sphericalSeparationArcsec, worldToPixelTan } from "./tanWcs";

export interface PixelPoint {
  x: number;
  y: number;
}

export interface TimeLapseFrameMetadata {
  frame_index: number;
  obs_id: string;
  epoch_id: string;
  detector: string;
  date_iso: string;
  mjd: number;
  wavelength_um: number;
  bandwidth_um: number;
  usable_pixel_fraction: number;
  background_mjy_sr: number;
  noise_std_mjy_sr: number;
  object_ra_deg: number;
  object_dec_deg: number;
  flux_mjy_sr: number | null;
  flux_ujy: number | null;
  snr: number | null;
  quality_flag: number;
  flag_labels: string[];
  target_px: PixelPoint;
  cutout_fits_url: string;
  frame_png_url: string;
  manually_marked?: boolean;
  data_origin?: string | null;
}

export interface TimeLapseResponse {
  query_ra_deg: number;
  query_dec_deg: number;
  fov_arcmin: number;
  detector: string;
  available_detectors: string[];
  alignment_mode: "fixed_sky" | "follow_object";
  sampling_mode: "epoch_best" | "all_compatible";
  isolate_moving_object: boolean;
  isolation_radius_pix?: number | null;
  can_animate: boolean;
  total_frames: number;
  total_sequence_frames?: number | null;
  excluded_unmarked_frames?: number | null;
  epochs_covered: string[];
  ordered_dates: string[];
  shape_ny_nx: [number, number];
  pixel_scale_arcsec: number;
  orientation: { north: string; east: string; origin: string };
  flux_unit: string;
  display_scale: {
    vmin: number;
    vmax: number;
    stretch: string;
    colormap: string;
  };
  initial_ra_deg?: number | null;
  initial_dec_deg?: number | null;
  final_ra_deg?: number | null;
  final_dec_deg?: number | null;
  angular_displacement_arcsec: number;
  time_baseline_days: number;
  estimated_motion_arcsec_per_yr?: number | null;
  motion_estimate_disclaimer?: string | null;
  frame_duration_ms: number;
  gif_url: string;
  gif_download_url: string;
  download_filename: string;
  scientific_warning: string | null;
  frames: TimeLapseFrameMetadata[];
}

export interface ManualMark {
  obsId: string;
  dateIso: string;
  mjd: number;
  raDeg?: number;
  decDeg?: number;
  skipped: boolean;
}

export interface SPHERExTimeLapseViewerProps {
  ra: number | string;
  dec: number | string;
  fovArcmin?: number;
  initialDetector?: string;
  targetName?: string;
  selectedObject?: SelectedObjectState | null;
  apiBaseUrl?: string;
  onFrameSelect?: (frame: TimeLapseFrameMetadata) => void;
}

const SPEED_OPTIONS = [0.5, 1, 2, 4] as const;

export const SPHERExTimeLapseViewer: React.FC<SPHERExTimeLapseViewerProps> = ({
  ra,
  dec,
  fovArcmin = 15.0,
  initialDetector = "auto",
  targetName,
  selectedObject = null,
  apiBaseUrl = API_BASE_URL,
  onFrameSelect,
}) => {
  const baseUrl = apiBaseUrl.replace(/\/$/, "");
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [loop, setLoop] = useState<boolean>(true);
  const [detector, setDetector] = useState<string>(initialDetector);
  const [alignmentMode, setAlignmentMode] = useState<"fixed_sky" | "follow_object">("fixed_sky");
  const [samplingMode, setSamplingMode] = useState<"epoch_best" | "all_compatible">("epoch_best");
  const [viewMode, setViewMode] = useState<"original" | "isolated">("original");
  const [isolationRadiusPix, setIsolationRadiusPix] = useState<number>(5.0);
  const [showReticle, setShowReticle] = useState<boolean>(true);

  // Manual Object Marking state (per obs_id)
  const [markMode, setMarkMode] = useState<boolean>(false);
  const [boundedSnap, setBoundedSnap] = useState<boolean>(false);
  const [marksByObsId, setMarksByObsId] = useState<Record<string, ManualMark>>({});
  const [undoStack, setUndoStack] = useState<Array<Record<string, ManualMark>>>([]);
  const [hoverPixel, setHoverPixel] = useState<{
    x: number;
    y: number;
    raDeg: number;
    decDeg: number;
  } | null>(null);
  const [originalSequenceObsIds, setOriginalSequenceObsIds] = useState<string[]>([]);
  const [markError, setMarkError] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const hasCoords = ra !== undefined && dec !== undefined && ra !== "" && dec !== "";
  const activeIsoFlag = viewMode === "isolated";

  // Build deterministic marks list only when marks exist or when isolated mode is active
  const manualMarksPayload = useMemo(() => {
    const entries = Object.values(marksByObsId);
    if (entries.length === 0) return null;
    return entries
      .slice()
      .sort((a, b) => a.mjd - b.mjd)
      .map((m) => ({
        obs_id: m.obsId,
        ra_deg: m.raDeg ?? null,
        dec_deg: m.decDeg ?? null,
        skipped: m.skipped,
      }));
  }, [marksByObsId]);

  const marksSignature = useMemo(() => {
    if (!activeIsoFlag || !manualMarksPayload) return "";
    return JSON.stringify(manualMarksPayload);
  }, [activeIsoFlag, manualMarksPayload]);

  const pmKey = selectedObject
    ? `${selectedObject.pmraMasYr ?? ""}|${selectedObject.pmdecMasYr ?? ""}|${selectedObject.refEpoch ?? ""}`
    : "";

  const requestKey = hasCoords
    ? `${ra}|${dec}|${fovArcmin}|${detector}|${alignmentMode}|${samplingMode}|${activeIsoFlag}|${isolationRadiusPix}|${playbackSpeed}|${loop}|${targetName ?? ""}|${pmKey}|${marksSignature}|${baseUrl}`
    : "";

  const [fetchState, setFetchState] = useState<{
    completedKey: string;
    data: TimeLapseResponse | null;
    preloading: boolean;
    error: string | null;
  }>({ completedKey: "", data: null, preloading: false, error: null });

  const loading = Boolean(requestKey && fetchState.completedKey !== requestKey);
  const data = fetchState.completedKey === requestKey ? fetchState.data : null;
  const preloadingImages = fetchState.completedKey === requestKey && fetchState.preloading;
  const error = fetchState.completedKey === requestKey ? fetchState.error : null;

  const resolveUrl = useCallback(
    (relativePath: string): string => {
      if (!relativePath) return "";
      if (relativePath.startsWith("http://") || relativePath.startsWith("https://")) {
        return relativePath;
      }
      return `${baseUrl}${relativePath.startsWith("/") ? "" : "/"}${relativePath}`;
    },
    [baseUrl],
  );

  // Clear stale manual marks only when fundamental sky field / detector changes
  const fieldKey = `${ra}|${dec}|${fovArcmin}|${detector}|${samplingMode}`;
  const prevFieldRef = useRef(fieldKey);
  useEffect(() => {
    if (prevFieldRef.current !== fieldKey) {
      prevFieldRef.current = fieldKey;
      setMarksByObsId({});
      setUndoStack([]);
      setOriginalSequenceObsIds([]);
      setViewMode("original");
      setMarkMode(false);
      setMarkError(null);
    }
  }, [fieldKey]);

  useEffect(() => {
    if (!requestKey) return;

    const controller = new AbortController();
    fetch(`${baseUrl}/api/images/timelapse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        ra,
        dec,
        fov_arcmin: fovArcmin,
        detector,
        alignment_mode: alignmentMode,
        sampling_mode: samplingMode,
        isolate_moving_object: activeIsoFlag,
        isolation_radius_pix: isolationRadiusPix,
        manual_marks: activeIsoFlag && manualMarksPayload ? manualMarksPayload : null,
        pmra_mas_yr: selectedObject?.pmraMasYr ?? null,
        pmdec_mas_yr: selectedObject?.pmdecMasYr ?? null,
        ref_epoch: selectedObject?.refEpoch ?? null,
        playback_speed: playbackSpeed,
        loop,
        target_name: targetName,
      }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.detail || `HTTP ${res.status}`);
        }
        return res.json() as Promise<TimeLapseResponse>;
      })
      .then(async (payload) => {
        setIsPlaying(false);
        setCurrentIndex(0);
        if (!payload.isolate_moving_object) {
          setOriginalSequenceObsIds(payload.frames.map((f) => f.obs_id));
        }
        setFetchState({ completedKey: requestKey, data: payload, preloading: true, error: null });
        await Promise.all(
          payload.frames.map(
            (frame) =>
              new Promise<void>((resolve) => {
                const img = new Image();
                img.onload = () => resolve();
                img.onerror = () => resolve();
                img.src = resolveUrl(frame.frame_png_url);
              }),
          ),
        );
        if (!controller.signal.aborted) {
          setFetchState((prev) =>
            prev.completedKey === requestKey ? { ...prev, preloading: false } : prev,
          );
        }
      })
      .catch((err: Error) => {
        if (err.name !== "AbortError") {
          setIsPlaying(false);
          setFetchState({
            completedKey: requestKey,
            data: null,
            preloading: false,
            error: err.message || "Unable to generate SPHEREx time-lapse.",
          });
        }
      });

    return () => controller.abort();
  }, [
    ra,
    dec,
    fovArcmin,
    detector,
    alignmentMode,
    samplingMode,
    activeIsoFlag,
    isolationRadiusPix,
    playbackSpeed,
    loop,
    targetName,
    selectedObject?.pmraMasYr,
    selectedObject?.pmdecMasYr,
    selectedObject?.refEpoch,
    manualMarksPayload,
    baseUrl,
    requestKey,
    resolveUrl,
  ]);

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!isPlaying || !data || data.frames.length < 2) {
      return;
    }

    const intervalMs = Math.max(120, Math.round(650 / playbackSpeed));
    timerRef.current = window.setTimeout(() => {
      if (currentIndex + 1 < data.frames.length) {
        setCurrentIndex(currentIndex + 1);
      } else if (loop) {
        setCurrentIndex(0);
      } else {
        setIsPlaying(false);
      }
    }, intervalMs);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isPlaying, playbackSpeed, loop, data, currentIndex]);

  const currentFrame: TimeLapseFrameMetadata | null = useMemo(() => {
    if (!data || data.frames.length === 0) return null;
    return data.frames[Math.min(currentIndex, data.frames.length - 1)];
  }, [data, currentIndex]);

  useEffect(() => {
    if (currentFrame && onFrameSelect) {
      onFrameSelect(currentFrame);
    }
  }, [currentFrame, onFrameSelect]);

  // Compute current frame's WCS parameters (Fixed Sky vs Follow Object)
  const currentWcsParams = useMemo(() => {
    if (!data || !currentFrame) return null;
    const ny = data.shape_ny_nx[0];
    const nx = data.shape_ny_nx[1];
    const currentMark = marksByObsId[currentFrame.obs_id];
    const centerRa =
      alignmentMode === "follow_object"
        ? (currentMark && !currentMark.skipped && currentMark.raDeg !== undefined
            ? currentMark.raDeg
            : currentFrame.object_ra_deg)
        : data.query_ra_deg;
    const centerDec =
      alignmentMode === "follow_object"
        ? (currentMark && !currentMark.skipped && currentMark.decDeg !== undefined
            ? currentMark.decDeg
            : currentFrame.object_dec_deg)
        : data.query_dec_deg;
    return {
      centerRaDeg: centerRa,
      centerDecDeg: centerDec,
      nx,
      ny,
      pixelScaleArcsec: data.pixel_scale_arcsec || 6.15,
    };
  }, [data, currentFrame, alignmentMode, marksByObsId]);

  const handleToggleMarkMode = () => {
    setMarkError(null);
    setMarkMode((prev) => {
      const next = !prev;
      if (next) {
        setIsPlaying(false);
        if (viewMode === "isolated") setViewMode("original");
      }
      return next;
    });
  };

  const handleFrameMouseMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!currentWcsParams || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pngX = Math.max(0, Math.min(currentWcsParams.nx, ((e.clientX - rect.left) / rect.width) * currentWcsParams.nx));
    const pngY = Math.max(0, Math.min(currentWcsParams.ny, ((e.clientY - rect.top) / rect.height) * currentWcsParams.ny));
    const sky = pixelToWorldTan(pngX, pngY, currentWcsParams);
    setHoverPixel({ x: pngX, y: pngY, raDeg: sky.raDeg, decDeg: sky.decDeg });
  };

  const pushMarkUndo = (snapshot: Record<string, ManualMark>) => {
    setUndoStack((prev) => [...prev.slice(-24), snapshot]);
  };

  const handleFrameClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!markMode || !currentFrame || !currentWcsParams || !imgRef.current) return;
    setMarkError(null);
    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pngX = ((e.clientX - rect.left) / rect.width) * currentWcsParams.nx;
    const pngY = ((e.clientY - rect.top) / rect.height) * currentWcsParams.ny;
    let sky = pixelToWorldTan(pngX, pngY, currentWcsParams);

    if (boundedSnap && currentFrame.cutout_fits_url) {
      try {
        const res = await fetch(`${baseUrl}/api/objects/identify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cutout_fits_url: currentFrame.cutout_fits_url,
            click_x: pngX,
            click_y: pngY,
            rendered_width: currentWcsParams.nx,
            rendered_height: currentWcsParams.ny,
            center_ra: currentWcsParams.centerRaDeg,
            center_dec: currentWcsParams.centerDecDeg,
            fov_arcmin: fovArcmin,
            refine_centroid: true,
          }),
        });
        if (res.ok) {
          const ident = await res.json();
          const sepArcsec = sphericalSeparationArcsec(sky.raDeg, sky.decDeg, ident.ra_deg, ident.dec_deg);
          // Bounded safety guard: only apply refined centroid within ~1.8 pixels (~11 arcsec)
          if (sepArcsec <= 1.8 * currentWcsParams.pixelScaleArcsec) {
            sky = { raDeg: ident.ra_deg, decDeg: ident.dec_deg };
          }
        }
      } catch {
        // Authoritative manual click remains intact if refine fails
      }
    }

    pushMarkUndo({ ...marksByObsId });
    setMarksByObsId((prev) => ({
      ...prev,
      [currentFrame.obs_id]: {
        obsId: currentFrame.obs_id,
        dateIso: currentFrame.date_iso,
        mjd: currentFrame.mjd,
        raDeg: sky.raDeg,
        decDeg: sky.decDeg,
        skipped: false,
      },
    }));
  };

  const handleSkipFrame = () => {
    if (!currentFrame) return;
    setMarkError(null);
    pushMarkUndo({ ...marksByObsId });
    setMarksByObsId((prev) => ({
      ...prev,
      [currentFrame.obs_id]: {
        obsId: currentFrame.obs_id,
        dateIso: currentFrame.date_iso,
        mjd: currentFrame.mjd,
        skipped: true,
      },
    }));
  };

  const handleUndoMark = () => {
    setMarkError(null);
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setMarksByObsId(last);
      return prev.slice(0, -1);
    });
  };

  const handleClearMarks = () => {
    setMarkError(null);
    if (Object.keys(marksByObsId).length > 0) {
      pushMarkUndo({ ...marksByObsId });
    }
    setMarksByObsId({});
    if (viewMode === "isolated") setViewMode("original");
  };

  const handleIsolateClick = () => {
    setMarkError(null);
    const nonSkippedCount = Object.values(marksByObsId).filter((m) => !m.skipped && m.raDeg !== undefined).length;
    if (Object.keys(marksByObsId).length > 0 && nonSkippedCount === 0) {
      setMarkError("Mark at least 1 frame (not skipped) before isolating the object.");
      return;
    }
    setIsPlaying(false);
    setMarkMode(false);
    setViewMode((prev) => (prev === "isolated" ? "original" : "isolated"));
  };

  const handlePrevFrame = () => {
    if (!data || data.frames.length === 0) return;
    setIsPlaying(false);
    setCurrentIndex((prev) => (prev > 0 ? prev - 1 : loop ? data.frames.length - 1 : 0));
  };

  const handleNextFrame = () => {
    if (!data || data.frames.length === 0) return;
    setIsPlaying(false);
    setCurrentIndex((prev) =>
      prev + 1 < data.frames.length ? prev + 1 : loop ? 0 : data.frames.length - 1,
    );
  };

  const totalSeqCount =
    originalSequenceObsIds.length || data?.total_sequence_frames || data?.total_frames || 0;
  const validMarks = useMemo(
    () =>
      Object.values(marksByObsId)
        .filter((m) => !m.skipped && m.raDeg !== undefined && m.decDeg !== undefined)
        .sort((a, b) => a.mjd - b.mjd),
    [marksByObsId],
  );
  const skippedCount = Object.values(marksByObsId).filter((m) => m.skipped).length;

  // Manual astrometric kinematics estimate from user's marks
  const manualKinematics = useMemo(() => {
    if (validMarks.length < 2) return null;
    const first = validMarks[0];
    const last = validMarks[validMarks.length - 1];
    const dispArcsec = sphericalSeparationArcsec(
      first.raDeg!,
      first.decDeg!,
      last.raDeg!,
      last.decDeg!,
    );
    const dtDays = Math.max(0, last.mjd - first.mjd);
    const estPerYr = dtDays > 0.01 ? dispArcsec / (dtDays / 365.25) : 0;
    return {
      initialRa: first.raDeg!,
      initialDec: first.decDeg!,
      finalRa: last.raDeg!,
      finalDec: last.decDeg!,
      dispArcsec,
      dtDays,
      estPerYr,
    };
  }, [validMarks]);

  const currentMark = currentFrame ? marksByObsId[currentFrame.obs_id] : undefined;
  const activeMarkPx = useMemo(() => {
    if (!currentFrame || !currentWcsParams || !currentMark || currentMark.skipped) return null;
    if (currentMark.raDeg === undefined || currentMark.decDeg === undefined) return null;
    return worldToPixelTan(currentMark.raDeg, currentMark.decDeg, currentWcsParams);
  }, [currentFrame, currentWcsParams, currentMark]);

  return (
    <div
      style={{
        background: "#0b1020",
        border: "1px solid #1e293b",
        borderRadius: "12px",
        padding: "16px",
        color: "#e2e8f0",
        fontFamily: "Inter, system-ui, sans-serif",
      }}
    >
      {/* Header Controls */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "12px",
          marginBottom: "12px",
          borderBottom: "1px solid #1e293b",
          paddingBottom: "10px",
        }}
      >
        <div>
          <div style={{ fontSize: "15px", fontWeight: 700, color: "#38bdf8" }}>
            SPHEREx Multi-Epoch Time-Lapse &amp; Manual Moving-Object Isolation
          </div>
          <div style={{ fontSize: "12px", color: "#94a3b8" }}>
            {viewMode === "isolated" ? "True Black (#000000) Isolated View" : "WCS-Aligned Original View"} &bull;{" "}
            {targetName || `RA ${ra} Dec ${dec}`}
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
          <label style={{ fontSize: "12px", color: "#94a3b8" }}>
            Detector:{" "}
            <select
              value={detector}
              onChange={(e) => setDetector(e.target.value)}
              style={{
                background: "#1e293b",
                color: "#f8fafc",
                border: "1px solid #334155",
                borderRadius: "6px",
                padding: "4px 8px",
                fontSize: "12px",
              }}
            >
              <option value="auto">Auto ({data?.detector || "Best"})</option>
              {(data?.available_detectors || ["D1", "D2", "D3", "D4", "D5", "D6"]).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>

          <div
            style={{
              display: "inline-flex",
              background: "#0f172a",
              border: "1px solid #334155",
              borderRadius: "6px",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              onClick={() => setAlignmentMode("fixed_sky")}
              style={{
                padding: "4px 10px",
                fontSize: "12px",
                border: "none",
                cursor: "pointer",
                background: alignmentMode === "fixed_sky" ? "#0284c7" : "transparent",
                color: alignmentMode === "fixed_sky" ? "#ffffff" : "#94a3b8",
              }}
            >
              Fixed Sky (WCS)
            </button>
            <button
              type="button"
              onClick={() => setAlignmentMode("follow_object")}
              style={{
                padding: "4px 10px",
                fontSize: "12px",
                border: "none",
                cursor: "pointer",
                background: alignmentMode === "follow_object" ? "#0284c7" : "transparent",
                color: alignmentMode === "follow_object" ? "#ffffff" : "#94a3b8",
              }}
            >
              Follow Object
            </button>
          </div>

          <select
            value={samplingMode}
            onChange={(e) => setSamplingMode(e.target.value as "epoch_best" | "all_compatible")}
            style={{
              background: "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: "6px",
              padding: "4px 8px",
              fontSize: "12px",
            }}
          >
            <option value="epoch_best">6-Month Epoch Representatives</option>
            <option value="all_compatible">All Compatible Exposures</option>
          </select>

          <div
            style={{
              display: "inline-flex",
              background: "#0f172a",
              border: "1px solid #334155",
              borderRadius: "6px",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              onClick={() => setViewMode("original")}
              style={{
                padding: "4px 10px",
                fontSize: "12px",
                border: "none",
                cursor: "pointer",
                background: viewMode === "original" ? "#334155" : "transparent",
                color: viewMode === "original" ? "#ffffff" : "#94a3b8",
              }}
            >
              Original
            </button>
            <button
              type="button"
              onClick={handleIsolateClick}
              style={{
                padding: "4px 10px",
                fontSize: "12px",
                border: "none",
                cursor: "pointer",
                background: viewMode === "isolated" ? "#10b981" : "transparent",
                color: viewMode === "isolated" ? "#052e16" : "#34d399",
                fontWeight: 700,
              }}
            >
              Isolate Source
            </button>
          </div>
        </div>
      </div>

      {/* Manual Object Marking Toolbar */}
      <div
        style={{
          marginBottom: "12px",
          padding: "10px 12px",
          background: "#0f172a",
          border: markMode ? "1px solid #f59e0b" : "1px solid #1e293b",
          borderRadius: "8px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          fontSize: "12px",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
          <button
            type="button"
            onClick={handleToggleMarkMode}
            style={{
              padding: "5px 12px",
              borderRadius: "6px",
              border: "none",
              cursor: "pointer",
              fontWeight: 700,
              background: markMode ? "#f59e0b" : "#1e293b",
              color: markMode ? "#0b1020" : "#f8fafc",
            }}
          >
            {markMode ? "Marking Active (Click Object Center)" : "Mark Object"}
          </button>

          <button
            type="button"
            onClick={handleSkipFrame}
            disabled={!currentFrame}
            style={{
              padding: "5px 10px",
              borderRadius: "6px",
              border: "1px solid #334155",
              background: "#1e293b",
              color: "#cbd5e1",
              cursor: "pointer",
            }}
          >
            Skip Frame
          </button>

          <button
            type="button"
            onClick={handleUndoMark}
            disabled={undoStack.length === 0}
            style={{
              padding: "5px 10px",
              borderRadius: "6px",
              border: "1px solid #334155",
              background: "#1e293b",
              color: "#cbd5e1",
              cursor: "pointer",
              opacity: undoStack.length === 0 ? 0.45 : 1,
            }}
          >
            Undo Mark
          </button>

          <button
            type="button"
            onClick={handleClearMarks}
            disabled={Object.keys(marksByObsId).length === 0}
            style={{
              padding: "5px 10px",
              borderRadius: "6px",
              border: "1px solid #334155",
              background: "#1e293b",
              color: "#fca5a5",
              cursor: "pointer",
              opacity: Object.keys(marksByObsId).length === 0 ? 0.45 : 1,
            }}
          >
            Clear All Marks
          </button>

          <label style={{ display: "flex", alignItems: "center", gap: "4px", color: "#cbd5e1", marginLeft: "4px" }}>
            <input
              type="checkbox"
              checked={boundedSnap}
              onChange={(e) => setBoundedSnap(e.target.checked)}
            />
            Bounded Centroid Snap
          </label>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "6px", color: "#cbd5e1" }}>
            <span>Radius: {isolationRadiusPix.toFixed(1)} px</span>
            <input
              type="range"
              min={2}
              max={15}
              step={0.5}
              value={isolationRadiusPix}
              onChange={(e) => setIsolationRadiusPix(Number(e.target.value))}
              style={{ width: "90px", accentColor: "#10b981" }}
            />
          </label>

          <span
            style={{
              padding: "3px 8px",
              borderRadius: "5px",
              background: "#1e293b",
              color: "#38bdf8",
              fontWeight: 600,
              fontFamily: "monospace",
            }}
          >
            {validMarks.length} of {totalSeqCount} frames marked
            {skippedCount > 0 ? ` (${skippedCount} skipped)` : ""}
          </span>
        </div>
      </div>

      {markError && (
        <div
          style={{
            marginBottom: "10px",
            padding: "8px 12px",
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid #ef4444",
            borderRadius: "6px",
            color: "#fca5a5",
            fontSize: "12px",
          }}
        >
          {markError}
        </div>
      )}

      {(loading || preloadingImages) && (
        <div
          style={{
            padding: "28px",
            textAlign: "center",
            background: "#0f172a",
            borderRadius: "8px",
            color: "#38bdf8",
            fontSize: "13px",
          }}
        >
          {loading
            ? activeIsoFlag
              ? "Isolating manually marked apertures against pure black (#000000) and rendering GIF…"
              : "Retrieving SPHEREx FITS frames & aligning WCS across epochs…"
            : "Preloading aligned frame sequence…"}
        </div>
      )}

      {error && !loading && (
        <div
          style={{
            padding: "14px",
            background: "rgba(239, 68, 68, 0.15)",
            border: "1px solid #ef4444",
            borderRadius: "8px",
            color: "#fca5a5",
            fontSize: "13px",
          }}
        >
          <strong>Time-Lapse Unavailable:</strong> {error}
        </div>
      )}

      {data?.scientific_warning && !loading && (
        <div
          style={{
            marginBottom: "10px",
            padding: "8px 12px",
            background: "rgba(245, 158, 11, 0.14)",
            border: "1px solid #f59e0b",
            borderRadius: "6px",
            color: "#fcd34d",
            fontSize: "12px",
          }}
        >
          <strong>Scientific Notice:</strong> {data.scientific_warning}
        </div>
      )}

      {data && currentFrame && !loading && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(280px, 1fr) 290px",
            gap: "14px",
            alignItems: "start",
          }}
        >
          <div>
            <div
              style={{
                position: "relative",
                width: "100%",
                aspectRatio: "16 / 9",
                background: activeIsoFlag ? "#000000" : "#050811",
                border: "1px solid #334155",
                borderRadius: "8px",
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <div
                style={{
                  position: "relative",
                  height: "100%",
                  aspectRatio: `${data.shape_ny_nx[1]} / ${data.shape_ny_nx[0]}`,
                }}
              >
                <img
                  ref={imgRef}
                  src={resolveUrl(currentFrame.frame_png_url)}
                  alt={`SPHEREx ${currentFrame.obs_id}`}
                  onMouseMove={handleFrameMouseMove}
                  onMouseLeave={() => setHoverPixel(null)}
                  onClick={handleFrameClick}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    imageRendering: "pixelated",
                    display: "block",
                    cursor: markMode ? "crosshair" : "default",
                  }}
                />

                {/* Only render markers in Original view; Isolated view stays free of selection/catalogue markers */}
                {!activeIsoFlag && (showReticle || activeMarkPx) && (
                  <svg
                    viewBox={`0 0 ${data.shape_ny_nx[1]} ${data.shape_ny_nx[0]}`}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      pointerEvents: "none",
                    }}
                  >
                    {showReticle && (
                      <circle
                        cx={currentFrame.target_px.x}
                        cy={currentFrame.target_px.y}
                        r={4.2}
                        fill="none"
                        stroke="#00e5ff"
                        strokeWidth={0.8}
                        strokeDasharray="1.5 1.2"
                      />
                    )}
                    {activeMarkPx && (
                      <g>
                        <circle
                          cx={activeMarkPx.x}
                          cy={activeMarkPx.y}
                          r={isolationRadiusPix}
                          fill="none"
                          stroke="#fbbf24"
                          strokeWidth={0.9}
                        />
                        <circle
                          cx={activeMarkPx.x}
                          cy={activeMarkPx.y}
                          r={1.1}
                          fill="#fbbf24"
                        />
                      </g>
                    )}
                  </svg>
                )}
              </div>

              <div
                style={{
                  position: "absolute",
                  top: "10px",
                  left: "10px",
                  background: "rgba(15, 23, 42, 0.85)",
                  padding: "5px 10px",
                  borderRadius: "6px",
                  border: "1px solid #334155",
                  fontSize: "12px",
                }}
              >
                <span style={{ color: "#38bdf8", fontWeight: 700 }}>{currentFrame.epoch_id}</span>{" "}
                &bull; {currentFrame.date_iso.replace("T", " ").slice(0, 19)} UTC
              </div>

              <div
                style={{
                  position: "absolute",
                  top: "10px",
                  right: "10px",
                  background: "rgba(15, 23, 42, 0.85)",
                  padding: "5px 10px",
                  borderRadius: "6px",
                  border: "1px solid #334155",
                  fontSize: "12px",
                  color: "#cbd5e1",
                }}
              >
                Frame <strong>{currentIndex + 1}</strong> / {data.total_frames} &bull; N&uarr; E&larr;
              </div>

              {hoverPixel && (
                <div
                  style={{
                    position: "absolute",
                    bottom: "8px",
                    left: "10px",
                    background: "rgba(15, 23, 42, 0.88)",
                    padding: "4px 8px",
                    borderRadius: "5px",
                    border: "1px solid #334155",
                    fontSize: "11px",
                    fontFamily: "monospace",
                    color: "#cbd5e1",
                  }}
                >
                  RA {hoverPixel.raDeg.toFixed(5)}° · Dec {hoverPixel.decDeg.toFixed(5)}° · px (
                  {hoverPixel.x.toFixed(1)}, {hoverPixel.y.toFixed(1)})
                </div>
              )}
            </div>

            {/* Playback & Export Controls */}
            <div
              style={{
                marginTop: "10px",
                padding: "10px 12px",
                background: "#0f172a",
                border: "1px solid #1e293b",
                borderRadius: "8px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span style={{ fontSize: "11px", color: "#94a3b8", minWidth: "75px" }}>
                  {data.ordered_dates[0]?.slice(0, 10)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, data.frames.length - 1)}
                  value={currentIndex}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setCurrentIndex(Number(e.target.value));
                  }}
                  style={{ flex: 1, accentColor: "#38bdf8", cursor: "pointer" }}
                />
                <span
                  style={{
                    fontSize: "11px",
                    color: "#94a3b8",
                    minWidth: "75px",
                    textAlign: "right",
                  }}
                >
                  {data.ordered_dates[data.ordered_dates.length - 1]?.slice(0, 10)}
                </span>
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <button
                    type="button"
                    onClick={handlePrevFrame}
                    disabled={data.frames.length < 2}
                    style={{
                      background: "#1e293b",
                      color: "#f8fafc",
                      border: "1px solid #334155",
                      borderRadius: "6px",
                      padding: "6px 10px",
                      cursor: "pointer",
                      fontSize: "12px",
                    }}
                  >
                    &#9664;&#9664; Previous Frame
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (!isPlaying && data && currentIndex >= data.frames.length - 1) {
                        setCurrentIndex(0);
                      }
                      setIsPlaying((p) => !p);
                    }}
                    disabled={data.frames.length < 2}
                    style={{
                      background: isPlaying ? "#f59e0b" : "#0284c7",
                      color: "#ffffff",
                      border: "none",
                      borderRadius: "6px",
                      padding: "6px 16px",
                      fontWeight: 700,
                      cursor: "pointer",
                      fontSize: "12px",
                    }}
                  >
                    {isPlaying ? "PAUSE" : "PLAY"}
                  </button>

                  <button
                    type="button"
                    onClick={handleNextFrame}
                    disabled={data.frames.length < 2}
                    style={{
                      background: "#1e293b",
                      color: "#f8fafc",
                      border: "1px solid #334155",
                      borderRadius: "6px",
                      padding: "6px 10px",
                      cursor: "pointer",
                      fontSize: "12px",
                    }}
                  >
                    Next Frame &#9654;&#9654;
                  </button>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
                  <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", color: "#94a3b8" }}>Speed:</span>
                    {SPEED_OPTIONS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => setPlaybackSpeed(spd)}
                        style={{
                          padding: "3px 7px",
                          fontSize: "11px",
                          borderRadius: "4px",
                          border: "1px solid #334155",
                          cursor: "pointer",
                          background: playbackSpeed === spd ? "#38bdf8" : "#1e293b",
                          color: playbackSpeed === spd ? "#0f172a" : "#cbd5e1",
                          fontWeight: playbackSpeed === spd ? 700 : 400,
                        }}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>

                  <label
                    style={{
                      fontSize: "12px",
                      color: "#cbd5e1",
                      display: "flex",
                      alignItems: "center",
                      gap: "4px",
                      cursor: "pointer",
                    }}
                  >
                    <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                    LOOP
                  </label>

                  {!activeIsoFlag && (
                    <label
                      style={{
                        fontSize: "12px",
                        color: "#cbd5e1",
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={showReticle}
                        onChange={(e) => setShowReticle(e.target.checked)}
                      />
                      Reticle
                    </label>
                  )}

                  <a
                    href={resolveUrl(data.gif_download_url)}
                    download={data.download_filename}
                    style={{
                      background: "#10b981",
                      color: "#052e16",
                      textDecoration: "none",
                      fontWeight: 700,
                      fontSize: "12px",
                      padding: "6px 12px",
                      borderRadius: "6px",
                    }}
                  >
                    Download GIF {activeIsoFlag ? "(Isolated)" : ""}
                  </a>
                </div>
              </div>
            </div>
          </div>

          {/* Right Telemetry + Manual Motion Estimates */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div
              style={{
                background: "#0f172a",
                border: "1px solid #1e293b",
                borderRadius: "8px",
                padding: "12px",
                fontSize: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ fontWeight: 700, color: "#38bdf8", borderBottom: "1px solid #1e293b", paddingBottom: "6px" }}>
                Frame Telemetry &amp; Calibration
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Observation ID:</span>{" "}
                <code style={{ color: "#f8fafc", wordBreak: "break-all" }}>{currentFrame.obs_id}</code>
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Mark Status:</span>{" "}
                <strong style={{ color: currentMark?.skipped ? "#f59e0b" : activeMarkPx ? "#34d399" : "#94a3b8" }}>
                  {currentMark?.skipped
                    ? "Skipped"
                    : activeMarkPx
                    ? `Marked (${currentMark?.raDeg?.toFixed(5)}°, ${currentMark?.decDeg?.toFixed(5)}°)`
                    : "Unmarked"}
                </strong>
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Survey Epochs:</span>{" "}
                {data.epochs_covered.join(" → ")} ({data.time_baseline_days} d)
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Detector / LVF Band:</span>{" "}
                {currentFrame.detector} &bull; {currentFrame.wavelength_um.toFixed(3)} &mu;m (&plusmn;
                {currentFrame.bandwidth_um.toFixed(3)} &mu;m)
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Measured Flux:</span>{" "}
                {currentFrame.flux_ujy != null
                  ? `${currentFrame.flux_ujy.toFixed(1)} µJy (${currentFrame.flux_mjy_sr?.toFixed(4)} MJy/sr, SNR ${currentFrame.snr})`
                  : "N/A"}
              </div>
              <div>
                <span style={{ color: "#94a3b8" }}>Quality Flags:</span>{" "}
                {currentFrame.flag_labels.length > 0 ? currentFrame.flag_labels.join(", ") : "CLEAN (0)"}
              </div>
            </div>

            {(manualKinematics || (activeIsoFlag && data.total_frames >= 2)) && (
              <div
                style={{
                  background: "#0f172a",
                  border: "1px solid #10b981",
                  borderRadius: "8px",
                  padding: "12px",
                  fontSize: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                <div style={{ fontWeight: 700, color: "#34d399", borderBottom: "1px solid #1e293b", paddingBottom: "6px" }}>
                  Manual Marking Motion Estimate
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Initial RA / Dec:</span>{" "}
                  <span style={{ fontFamily: "monospace" }}>
                    {(manualKinematics?.initialRa ?? data.initial_ra_deg ?? 0).toFixed(6)}°,{" "}
                    {(manualKinematics?.initialDec ?? data.initial_dec_deg ?? 0).toFixed(6)}°
                  </span>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Final RA / Dec:</span>{" "}
                  <span style={{ fontFamily: "monospace" }}>
                    {(manualKinematics?.finalRa ?? data.final_ra_deg ?? 0).toFixed(6)}°,{" "}
                    {(manualKinematics?.finalDec ?? data.final_dec_deg ?? 0).toFixed(6)}°
                  </span>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Angular Displacement:</span>{" "}
                  <strong style={{ color: "#38bdf8", fontFamily: "monospace" }}>
                    {(manualKinematics?.dispArcsec ?? data.angular_displacement_arcsec).toFixed(2)}&Prime;
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Time Baseline:</span>{" "}
                  <strong style={{ fontFamily: "monospace" }}>
                    {(manualKinematics?.dtDays ?? data.time_baseline_days).toFixed(2)} days
                  </strong>
                </div>
                <div>
                  <span style={{ color: "#94a3b8" }}>Estimated Apparent Motion:</span>{" "}
                  <strong style={{ color: "#fbbf24", fontFamily: "monospace" }}>
                    {(manualKinematics?.estPerYr ?? data.estimated_motion_arcsec_per_yr ?? 0).toFixed(2)}&Prime;/yr
                  </strong>
                </div>
                <p style={{ fontSize: "11px", color: "#94a3b8", marginTop: "4px", lineHeight: 1.4 }}>
                  {data.motion_estimate_disclaimer ||
                    "Estimate based on manual markings across limited observations; not confirmed proper motion or orbital motion."}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SPHERExTimeLapseViewer;
