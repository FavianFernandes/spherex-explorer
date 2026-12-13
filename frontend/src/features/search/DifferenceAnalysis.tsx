import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Crosshair, Expand, Layers, Loader2, RotateCcw, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react'
import { resolveApiUrl } from '@/api/baseUrl'
import { useDifferenceImage } from '@/api/hooks/useDifferenceImage'
import type { components } from '@/api/schema'
import { pixelToWorldTan } from './tanWcs'

type ObservationFrame = components['schemas']['ObservationFrame']
type DifferenceResponse = components['schemas']['DifferenceResponse']
type DifferenceCandidate = components['schemas']['DifferenceCandidate']

type Props = {
  ra: number
  dec: number
  fovArcmin?: number
  firstFrame?: ObservationFrame
  secondFrame?: ObservationFrame
  selectedCandidateId?: string | null
  onSelectCandidate?: (
    candidate: DifferenceCandidate,
    meta: { detector?: string; dateIso?: string; wavelengthUm?: number },
  ) => void
}

type DiffViewMode = 'difference' | 'significance'

type ViewTransform = {
  zoom: number
  x: number
  y: number
}

type ImageDrawBox = {
  x: number
  y: number
  drawWidth: number
  drawHeight: number
  imgWidth: number
  imgHeight: number
  scale: number
}

type HoverState = {
  canvasX: number
  canvasY: number
  canvasWidth: number
  canvasHeight: number
  imgX: number
  imgY: number
  raDeg: number
  decDeg: number
  residualMjySr: number | null
  hoveredCandidate: DifferenceCandidate | null
}

function decodeResidualMap(b64: string | null | undefined, ny: number, nx: number): Float32Array | null {
  if (!b64 || ny <= 0 || nx <= 0) return null
  try {
    const bin = atob(b64)
    const expectedBytes = ny * nx * 4
    if (bin.length < expectedBytes) return null
    const bytes = new Uint8Array(expectedBytes)
    for (let i = 0; i < expectedBytes; i++) {
      bytes[i] = bin.charCodeAt(i)
    }
    const view = new DataView(bytes.buffer)
    const out = new Float32Array(ny * nx)
    for (let i = 0; i < ny * nx; i++) {
      out[i] = view.getFloat32(i * 4, true)
    }
    return out
  } catch {
    return null
  }
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString()
}

type InteractivePanelProps = {
  imageUrl: string | null | undefined
  label: string
  sublabel?: string
  ra: number
  dec: number
  nx: number
  ny: number
  pixelScaleArcsec: number
  view: ViewTransform
  onViewChange: (updater: (prev: ViewTransform) => ViewTransform) => void
  residualMap: Float32Array | null
  candidates?: DifferenceCandidate[]
  selectedCandidateId?: string | null
  sharedHoverImgPos: { imgX: number; imgY: number } | null
  onHoverImgPos: (pos: { imgX: number; imgY: number } | null) => void
  onSelectCandidate?: (candidate: DifferenceCandidate) => void
  heightClassName?: string
}

function DiffCanvasPanel({
  imageUrl,
  label,
  sublabel,
  ra,
  dec,
  nx,
  ny,
  pixelScaleArcsec,
  view,
  onViewChange,
  residualMap,
  candidates = [],
  selectedCandidateId,
  sharedHoverImgPos,
  onHoverImgPos,
  onSelectCandidate,
  heightClassName = 'h-[320px]',
}: InteractivePanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageBoxRef = useRef<ImageDrawBox | null>(null)
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, baseX: 0, baseY: 0 })
  const [loadedImage, setLoadedImage] = useState<{ url: string; img: HTMLImageElement } | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [localHover, setLocalHover] = useState<HoverState | null>(null)

  const resolvedUrl = resolveApiUrl(imageUrl ?? '')

  useEffect(() => {
    if (!resolvedUrl) return
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!cancelled) {
        setLoadedImage({ url: resolvedUrl, img })
        setFailedUrl(null)
      }
    }
    img.onerror = () => {
      if (!cancelled) {
        setFailedUrl(resolvedUrl)
      }
    }
    img.src = resolvedUrl
    return () => {
      cancelled = true
    }
  }, [resolvedUrl])

  const activeImg = loadedImage && loadedImage.url === resolvedUrl ? loadedImage.img : null
  const loadFailed = Boolean(resolvedUrl && failedUrl === resolvedUrl && !activeImg)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const draw = () => {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!width || !height) return

      const dpr = window.devicePixelRatio || 1
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr)
        canvas.height = Math.round(height * dpr)
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#050a16'
      ctx.fillRect(0, 0, width, height)

      if (!activeImg) {
        imageBoxRef.current = null
        ctx.fillStyle = '#94a3b8'
        ctx.font = '12px Inter, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(
          loadFailed ? 'Preview image unavailable' : resolvedUrl ? 'Loading frame...' : 'No frame image available',
          width / 2,
          height / 2,
        )
        return
      }

      const fit = Math.min(width / activeImg.width, height / activeImg.height)
      const scale = fit * view.zoom
      const drawWidth = activeImg.width * scale
      const drawHeight = activeImg.height * scale
      const x = (width - drawWidth) / 2 + view.x
      const y = (height - drawHeight) / 2 + view.y
      imageBoxRef.current = {
        x,
        y,
        drawWidth,
        drawHeight,
        imgWidth: activeImg.width,
        imgHeight: activeImg.height,
        scale,
      }

      ctx.imageSmoothingEnabled = view.zoom < 3
      ctx.drawImage(activeImg, x, y, drawWidth, drawHeight)

      // Candidate circles
      candidates.forEach((cand, idx) => {
        const cx = x + cand.png_x * scale
        const cy = y + cand.png_y * scale
        const isSel = selectedCandidateId === cand.candidate_id
        const isPos = cand.residual_type === 'positive_later_brighter'
        const strokeColor = isSel ? '#10b981' : isPos ? '#fb7185' : '#38bdf8'

        ctx.save()
        ctx.strokeStyle = strokeColor
        ctx.lineWidth = isSel ? 2.2 : 1.5
        ctx.beginPath()
        ctx.arc(cx, cy, isSel ? 12 : 9, 0, Math.PI * 2)
        ctx.stroke()

        if (cand.match.counterpart_px) {
          const prevX = x + cand.match.counterpart_px.x * scale
          const prevY = y + cand.match.counterpart_px.y * scale
          ctx.setLineDash([3, 3])
          ctx.strokeStyle = '#94a3b8'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(prevX, prevY)
          ctx.lineTo(cx, cy)
          ctx.stroke()
          ctx.setLineDash([])
        }

        ctx.fillStyle = strokeColor
        ctx.font = 'bold 10px ui-monospace, monospace'
        ctx.textAlign = 'left'
        ctx.fillText(`C${idx + 1}`, cx + 11, cy - 8)
        ctx.restore()
      })

      // Synced hover crosshair across side-by-side panels
      if (sharedHoverImgPos) {
        const hx = x + sharedHoverImgPos.imgX * scale
        const hy = y + sharedHoverImgPos.imgY * scale
        ctx.save()
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)'
        ctx.lineWidth = 1
        ctx.setLineDash([3, 3])
        ctx.beginPath()
        ctx.moveTo(hx - 14, hy)
        ctx.lineTo(hx + 14, hy)
        ctx.moveTo(hx, hy - 14)
        ctx.lineTo(hx, hy + 14)
        ctx.stroke()
        ctx.restore()
      }
    }

    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [activeImg, loadFailed, resolvedUrl, view, candidates, selectedCandidateId, sharedHoverImgPos])

  const readPointFromPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    const box = imageBoxRef.current
    if (!canvas || !box) return null
    const rect = canvas.getBoundingClientRect()
    const canvasX = clientX - rect.left
    const canvasY = clientY - rect.top
    const imgX = (canvasX - box.x) / box.scale
    const imgY = (canvasY - box.y) / box.scale
    if (imgX < 0 || imgY < 0 || imgX >= box.imgWidth || imgY >= box.imgHeight) return null

    const mapCol = Math.max(0, Math.min(nx - 1, Math.floor((imgX / box.imgWidth) * nx)))
    const mapRow = Math.max(0, Math.min(ny - 1, Math.floor((imgY / box.imgHeight) * ny)))
    let residualMjySr: number | null = null
    if (residualMap && mapRow * nx + mapCol < residualMap.length) {
      const val = residualMap[mapRow * nx + mapCol]
      residualMjySr = Number.isFinite(val) ? val : null
    }

    const wcsX = (imgX / box.imgWidth) * nx
    const wcsY = (imgY / box.imgHeight) * ny
    const { raDeg, decDeg } = pixelToWorldTan(wcsX, wcsY, {
      centerRaDeg: ra,
      centerDecDeg: dec,
      nx,
      ny,
      pixelScaleArcsec,
    })

    let nearestCand: DifferenceCandidate | null = null
    let bestDist = 14
    for (const cand of candidates) {
      const cx = box.x + cand.png_x * box.scale
      const cy = box.y + cand.png_y * box.scale
      const dist = Math.hypot(canvasX - cx, canvasY - cy)
      if (dist <= bestDist) {
        bestDist = dist
        nearestCand = cand
      }
    }

    return {
      canvasX,
      canvasY,
      canvasWidth: canvas.clientWidth,
      canvasHeight: canvas.clientHeight,
      imgX,
      imgY,
      raDeg,
      decDeg,
      residualMjySr,
      hoveredCandidate: nearestCand,
    }
  }

  return (
    <div className="flex flex-col rounded-xl border border-slate-800 bg-[#050a16] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-slate-900/70 border-b border-slate-800/80">
        <span className="text-[11px] font-semibold text-slate-200">{label}</span>
        {sublabel ? <span className="text-[10px] font-mono text-slate-400 truncate max-w-[65%]">{sublabel}</span> : null}
      </div>
      <div className={`relative w-full ${heightClassName}`}>
        <canvas
          ref={canvasRef}
          className={`w-full h-full block ${localHover?.hoveredCandidate ? 'cursor-pointer' : 'cursor-crosshair'}`}
          onMouseDown={(e) => {
            dragRef.current = {
              active: true,
              moved: false,
              startX: e.clientX,
              startY: e.clientY,
              baseX: view.x,
              baseY: view.y,
            }
          }}
          onMouseMove={(e) => {
            if (dragRef.current.active) {
              const dx = e.clientX - dragRef.current.startX
              const dy = e.clientY - dragRef.current.startY
              if (Math.hypot(dx, dy) > 4) {
                dragRef.current.moved = true
                onViewChange((prev) => ({
                  ...prev,
                  x: dragRef.current.baseX + dx,
                  y: dragRef.current.baseY + dy,
                }))
                return
              }
            }
            const pt = readPointFromPointer(e.clientX, e.clientY)
            setLocalHover(pt)
            onHoverImgPos(pt ? { imgX: pt.imgX, imgY: pt.imgY } : null)
          }}
          onMouseUp={(e) => {
            const wasMoved = dragRef.current.moved
            dragRef.current.active = false
            if (wasMoved) return
            const pt = readPointFromPointer(e.clientX, e.clientY)
            if (pt?.hoveredCandidate && onSelectCandidate) {
              onSelectCandidate(pt.hoveredCandidate)
            }
          }}
          onMouseLeave={() => {
            dragRef.current.active = false
            setLocalHover(null)
            onHoverImgPos(null)
          }}
          onWheel={(e) => {
            e.preventDefault()
            const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
            onViewChange((prev) => ({
              ...prev,
              zoom: Math.max(0.75, Math.min(12, prev.zoom * factor)),
            }))
          }}
        />

        {localHover && (
          <div
            className="pointer-events-none absolute z-20 rounded-md border border-slate-700/90 bg-slate-950/92 px-2.5 py-1.5 text-[10px] text-slate-200 shadow-lg backdrop-blur"
            style={{
              left: Math.min(Math.max(8, localHover.canvasX + 12), Math.max(8, localHover.canvasWidth - 195)),
              top: Math.min(Math.max(8, localHover.canvasY + 12), Math.max(8, localHover.canvasHeight - 85)),
            }}
          >
            <div className="font-mono text-slate-300">
              RA {localHover.raDeg.toFixed(5)}° · Dec {localHover.decDeg.toFixed(5)}°
            </div>
            {residualMap ? (
              <div className="font-mono mt-0.5">
                Residual:{' '}
                <span
                  className={
                    localHover.residualMjySr === null
                      ? 'text-slate-400'
                      : localHover.residualMjySr >= 0
                        ? 'text-rose-300'
                        : 'text-sky-300'
                  }
                >
                  {localHover.residualMjySr === null
                    ? 'Masked / Invalid'
                    : `${localHover.residualMjySr >= 0 ? '+' : ''}${localHover.residualMjySr.toFixed(4)} MJy/sr`}
                </span>
              </div>
            ) : null}
            {localHover.hoveredCandidate ? (
              <div className="mt-1 text-emerald-300 font-medium">
                Click to select candidate ({localHover.hoveredCandidate.significance_sigma.toFixed(1)}σ)
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

export default function DifferenceAnalysis({
  ra,
  dec,
  fovArcmin = 15,
  firstFrame,
  secondFrame,
  selectedCandidateId,
  onSelectCandidate,
}: Props) {
  const difference = useDifferenceImage()
  const [viewMode, setViewMode] = useState<DiffViewMode>('difference')
  const [expanded, setExpanded] = useState(false)
  const [view, setView] = useState<ViewTransform>({ zoom: 1, x: 0, y: 0 })
  const [sharedHoverImgPos, setSharedHoverImgPos] = useState<{ imgX: number; imgY: number } | null>(null)

  const reqEarlyUrl = firstFrame?.cutout_fits_url ?? ''
  const reqLateUrl = secondFrame?.cutout_fits_url ?? ''
  const isCurrentDiff =
    Boolean(difference.data) &&
    difference.variables?.early_cutout_fits_url === reqEarlyUrl &&
    difference.variables?.late_cutout_fits_url === reqLateUrl &&
    difference.variables?.fov_arcmin === fovArcmin
  const activeDiff: DifferenceResponse | undefined = isCurrentDiff ? difference.data : undefined

  const nx = activeDiff?.shape_ny_nx?.[1] ?? 200
  const ny = activeDiff?.shape_ny_nx?.[0] ?? 200
  const pixelScale = activeDiff?.pixel_scale_arcsec ?? 6.15

  const residualMap = useMemo(
    () => decodeResidualMap(activeDiff?.residual_map_b64, ny, nx),
    [activeDiff?.residual_map_b64, ny, nx],
  )

  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded])

  const canCompare = Boolean(firstFrame?.cutout_fits_url && secondFrame?.cutout_fits_url)
  const sameFrame = Boolean(canCompare && firstFrame?.obs_id === secondFrame?.obs_id)

  const handleRun = () => {
    if (!firstFrame?.cutout_fits_url || !secondFrame?.cutout_fits_url) return
    setView({ zoom: 1, x: 0, y: 0 })
    difference.mutate({
      early_cutout_fits_url: firstFrame.cutout_fits_url,
      late_cutout_fits_url: secondFrame.cutout_fits_url,
      ra,
      dec,
      fov_arcmin: fovArcmin,
      threshold_sigma: 5,
    })
  }

  const vmaxDisplay = useMemo(() => {
    const raw = activeDiff?.display_scale?.vmax
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
  }, [activeDiff?.display_scale])

  const emitSelectCandidate = (candidate: DifferenceCandidate) => {
    if (!onSelectCandidate || !activeDiff) return
    onSelectCandidate(candidate, {
      detector: activeDiff.late_detector ?? activeDiff.early_detector ?? undefined,
      dateIso: activeDiff.late_date,
      wavelengthUm: activeDiff.late_wavelength_um,
    })
  }

  const diffPreviewUrl =
    activeDiff && viewMode === 'significance' ? activeDiff.significance_png_url : activeDiff?.difference_png_url

  const legendBlock = (
    <div className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-3 py-2 text-[11px] space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
        <span className="font-medium text-slate-200">Convention: Later − Scaled Earlier</span>
        {vmaxDisplay !== null ? (
          <span className="font-mono text-[10px] text-slate-400">
            Scale ±{vmaxDisplay.toFixed(3)} MJy/sr
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-300">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 border border-rose-300/60" />
          Red (+): Later brighter
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-slate-400/70 border border-slate-300/40" />
          Grey (~0): Unchanged
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-sky-500 border border-sky-300/60" />
          Blue (−): Later fainter
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-[#0a0e18] border border-slate-600" />
          Dark: Masked / Edge
        </span>
      </div>
    </div>
  )

  const metadataBlock = activeDiff ? (
    <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800/80 bg-slate-950/55 px-2.5 py-2 text-[10px]">
      <div>
        <span className="text-slate-500">Earlier: </span>
        <span className="font-mono text-slate-200">
          {formatShortDate(activeDiff.early_date)} · {activeDiff.early_detector ?? firstFrame?.detector ?? '—'} ·{' '}
          {activeDiff.early_wavelength_um.toFixed(2)} µm
        </span>
      </div>
      <div>
        <span className="text-slate-500">Later: </span>
        <span className="font-mono text-slate-200">
          {formatShortDate(activeDiff.late_date)} · {activeDiff.late_detector ?? secondFrame?.detector ?? '—'} ·{' '}
          {activeDiff.late_wavelength_um.toFixed(2)} µm
        </span>
      </div>
      <div>
        <span className="text-slate-500">Scale Factor: </span>
        <span className="font-mono text-slate-200">{activeDiff.photometric_scale_factor.toFixed(3)}×</span>
      </div>
      <div>
        <span className="text-slate-500">Noise / Threshold: </span>
        <span className="font-mono text-slate-200">
          RMS {activeDiff.noise_rms_mjy_sr !== null && activeDiff.noise_rms_mjy_sr !== undefined ? `${activeDiff.noise_rms_mjy_sr.toFixed(4)} MJy/sr` : '—'} ·{' '}
          {(activeDiff.detection_threshold_sigma ?? 5).toFixed(1)}σ (
          {activeDiff.detection_threshold_mjy_sr !== null && activeDiff.detection_threshold_mjy_sr !== undefined
            ? `${activeDiff.detection_threshold_mjy_sr.toFixed(4)} MJy/sr`
            : '—'}
          )
        </span>
      </div>
    </div>
  ) : null

  const candidateSection = activeDiff ? (
    <div className="space-y-1.5">
      {activeDiff.candidates.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-300 space-y-1">
          <div className="font-medium text-slate-200">Zero potential detections above threshold</div>
          <p className="text-slate-400">
            {activeDiff.zero_candidates_reason ||
              `No sources exceeded the current ${(activeDiff.detection_threshold_sigma ?? 5).toFixed(1)}σ detection threshold.`}
          </p>
        </div>
      ) : (
        <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
          {activeDiff.candidates.map((cand, idx) => {
            const isSel = selectedCandidateId === cand.candidate_id
            const isPositive = cand.residual_type === 'positive_later_brighter'
            return (
              <button
                key={cand.candidate_id}
                type="button"
                onClick={() => emitSelectCandidate(cand)}
                className={`w-full text-left flex items-center justify-between rounded-lg border px-2.5 py-2 text-[11px] transition-colors ${
                  isSel
                    ? 'border-emerald-500/70 bg-emerald-500/10'
                    : 'border-slate-800 bg-slate-950/50 hover:border-cyan-500/40 hover:bg-slate-900/70'
                }`}
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-semibold text-slate-100">C{idx + 1}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        isPositive ? 'bg-rose-500/15 text-rose-300' : 'bg-sky-500/15 text-sky-300'
                      }`}
                    >
                      {isPositive ? '+ Later brighter' : '− Later fainter'}
                    </span>
                    <Crosshair className="w-3 h-3 text-slate-500" />
                  </div>
                  <div className="font-mono text-[10px] text-slate-400 truncate">
                    RA {cand.ra_deg.toFixed(5)}°, Dec {cand.dec_deg.toFixed(5)}°
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {cand.match.matched
                      ? `Match: ${cand.match.match_type}${cand.match.gaia_source_id ? ` · Gaia ${cand.match.gaia_source_id}` : ''}${cand.match.separation_arcsec !== null && cand.match.separation_arcsec !== undefined ? ` (${cand.match.separation_arcsec.toFixed(2)}")` : ''}`
                      : cand.match.discovery_status || 'Unmatched residual'}
                  </div>
                </div>
                <div className="text-right font-mono shrink-0 ml-2">
                  <div className={isPositive ? 'text-rose-300' : 'text-sky-300'}>
                    {cand.peak_residual_mjy_sr >= 0 ? '+' : ''}
                    {cand.peak_residual_mjy_sr.toFixed(3)}
                  </div>
                  <div className="text-[10px] text-amber-300">{cand.significance_sigma.toFixed(1)}σ</div>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  ) : null

  return (
    <div className="space-y-3">
      <div className="text-xs text-slate-400 leading-relaxed">
        Reproject and subtract the earlier epoch from the later epoch on calibrated FITS surface brightness
        to reveal flux variability or moving sources.
      </div>

      <button
        type="button"
        disabled={!canCompare || sameFrame || difference.isPending}
        onClick={handleRun}
        className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 text-xs font-semibold flex items-center justify-center gap-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        {difference.isPending ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Computing FITS Difference...
          </>
        ) : (
          <>
            <Sparkles className="w-3.5 h-3.5" />
            Run Difference Imaging
          </>
        )}
      </button>

      {sameFrame && (
        <div className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
          Selected and comparison frames are identical. Choose two different epochs.
        </div>
      )}

      {!canCompare && (
        <div className="text-xs text-slate-500 bg-slate-950/40 border border-slate-800/80 rounded-lg px-3 py-2">
          Select a frame from the timeline and another epoch for comparison.
        </div>
      )}

      {difference.isError && (
        <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-3">
          {difference.error?.message || 'Difference computation failed.'}
        </div>
      )}

      {activeDiff && (
        <div className="space-y-2.5 pt-1">
          {(!activeDiff.wavelength_compatible || activeDiff.scientific_warning) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
              <div>
                <div className="font-semibold">
                  {activeDiff.wavelength_compatible ? 'Scientific Note' : 'Spectral Mismatch Warning'}
                </div>
                <p className="text-amber-200/90 mt-0.5">
                  {activeDiff.scientific_warning ||
                    'Selected epochs have significantly different effective wavelengths; residuals may be spectral rather than temporal.'}
                </p>
              </div>
            </div>
          )}

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 rounded-lg bg-slate-950 p-0.5 border border-slate-800 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('difference')}
                className={`px-2 py-1 rounded-md transition-colors ${
                  viewMode === 'difference' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Residual
              </button>
              <button
                type="button"
                onClick={() => setViewMode('significance')}
                className={`px-2 py-1 rounded-md transition-colors ${
                  viewMode === 'significance' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Significance (σ)
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Zoom in"
                onClick={() => setView((v) => ({ ...v, zoom: Math.min(12, v.zoom * 1.25) }))}
                className="p-1.5 rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:text-white"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Zoom out"
                onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.75, v.zoom / 1.25) }))}
                className="p-1.5 rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:text-white"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Reset zoom and pan"
                onClick={() => setView({ zoom: 1, x: 0, y: 0 })}
                className="p-1.5 rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:text-white"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="px-2 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20 text-[11px] font-medium flex items-center gap-1"
              >
                <Expand className="w-3.5 h-3.5" />
                Expand Side-by-Side
              </button>
            </div>
          </div>

          <DiffCanvasPanel
            imageUrl={diffPreviewUrl}
            label={viewMode === 'difference' ? 'Difference Image (Later − Scaled Earlier)' : 'Significance Map (|ΔF| / σ)'}
            sublabel={`Zoom ${view.zoom.toFixed(1)}× · Hover for RA/Dec & MJy/sr`}
            ra={ra}
            dec={dec}
            nx={nx}
            ny={ny}
            pixelScaleArcsec={pixelScale}
            view={view}
            onViewChange={setView}
            residualMap={residualMap}
            candidates={activeDiff.candidates}
            selectedCandidateId={selectedCandidateId}
            sharedHoverImgPos={sharedHoverImgPos}
            onHoverImgPos={setSharedHoverImgPos}
            onSelectCandidate={emitSelectCandidate}
            heightClassName="h-[320px]"
          />

          {legendBlock}
          {metadataBlock}

          <div className="flex items-center justify-between text-[11px] pt-1">
            <span className="text-slate-400 font-medium flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-amber-400" />
              Detections ({activeDiff.candidates.length})
            </span>
            <span className="font-mono text-[10px] text-slate-500">Click candidate to inspect</span>
          </div>
          {candidateSection}
        </div>
      )}

      {expanded && activeDiff && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-md p-4 lg:p-6 flex flex-col gap-3 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="Expanded Difference Imaging Side-by-Side View"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Difference Imaging Side-by-Side Inspector</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Synchronized pan/zoom and WCS cursor across Earlier ({formatShortDate(activeDiff.early_date)},{' '}
                {activeDiff.early_detector ?? '—'}, {activeDiff.early_wavelength_um.toFixed(2)} µm), Later (
                {formatShortDate(activeDiff.late_date)}, {activeDiff.late_detector ?? '—'},{' '}
                {activeDiff.late_wavelength_um.toFixed(2)} µm), and Residual frames.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('difference')}
                  className={`px-2.5 py-1 rounded-md ${
                    viewMode === 'difference' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Difference
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('significance')}
                  className={`px-2.5 py-1 rounded-md ${
                    viewMode === 'significance' ? 'bg-slate-800 text-white font-medium' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Significance
                </button>
              </div>
              <button
                type="button"
                onClick={() => setView((v) => ({ ...v, zoom: Math.min(12, v.zoom * 1.25) }))}
                className="p-2 rounded-lg border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800"
                title="Zoom in"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.75, v.zoom / 1.25) }))}
                className="p-2 rounded-lg border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800"
                title="Zoom out"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setView({ zoom: 1, x: 0, y: 0 })}
                className="px-2.5 py-2 rounded-lg border border-slate-800 bg-slate-900 text-xs text-slate-200 hover:bg-slate-800 flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-800 text-xs text-white hover:bg-slate-700 flex items-center gap-1"
              >
                <X className="w-4 h-4" />
                Close
              </button>
            </div>
          </div>

          {(!activeDiff.wavelength_compatible || activeDiff.scientific_warning) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
              <span>
                {activeDiff.scientific_warning ||
                  'Significant wavelength difference between selected frames — residuals may reflect spectral slope rather than variability or motion.'}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 flex-1 min-h-[380px]">
            <DiffCanvasPanel
              imageUrl={activeDiff.early_png_url ?? firstFrame?.preview_png_url}
              label="1. Earlier Observation"
              sublabel={`${formatShortDate(activeDiff.early_date)} · ${activeDiff.early_detector ?? '—'} · ${activeDiff.early_wavelength_um.toFixed(2)} µm`}
              ra={ra}
              dec={dec}
              nx={nx}
              ny={ny}
              pixelScaleArcsec={pixelScale}
              view={view}
              onViewChange={setView}
              residualMap={null}
              candidates={activeDiff.candidates}
              selectedCandidateId={selectedCandidateId}
              sharedHoverImgPos={sharedHoverImgPos}
              onHoverImgPos={setSharedHoverImgPos}
              onSelectCandidate={emitSelectCandidate}
              heightClassName="h-[380px] lg:h-[430px]"
            />
            <DiffCanvasPanel
              imageUrl={activeDiff.late_png_url ?? secondFrame?.preview_png_url}
              label="2. Later Observation"
              sublabel={`${formatShortDate(activeDiff.late_date)} · ${activeDiff.late_detector ?? '—'} · ${activeDiff.late_wavelength_um.toFixed(2)} µm`}
              ra={ra}
              dec={dec}
              nx={nx}
              ny={ny}
              pixelScaleArcsec={pixelScale}
              view={view}
              onViewChange={setView}
              residualMap={null}
              candidates={activeDiff.candidates}
              selectedCandidateId={selectedCandidateId}
              sharedHoverImgPos={sharedHoverImgPos}
              onHoverImgPos={setSharedHoverImgPos}
              onSelectCandidate={emitSelectCandidate}
              heightClassName="h-[380px] lg:h-[430px]"
            />
            <DiffCanvasPanel
              imageUrl={diffPreviewUrl}
              label={viewMode === 'difference' ? '3. Difference (Later − Scaled Earlier)' : '3. Significance Map (|ΔF| / σ)'}
              sublabel={`Scale ${activeDiff.photometric_scale_factor.toFixed(3)}× · Threshold ${(activeDiff.detection_threshold_sigma ?? 5).toFixed(1)}σ`}
              ra={ra}
              dec={dec}
              nx={nx}
              ny={ny}
              pixelScaleArcsec={pixelScale}
              view={view}
              onViewChange={setView}
              residualMap={residualMap}
              candidates={activeDiff.candidates}
              selectedCandidateId={selectedCandidateId}
              sharedHoverImgPos={sharedHoverImgPos}
              onHoverImgPos={setSharedHoverImgPos}
              onSelectCandidate={emitSelectCandidate}
              heightClassName="h-[380px] lg:h-[430px]"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-2">
              {legendBlock}
              {metadataBlock}
            </div>
            <div>{candidateSection}</div>
          </div>
        </div>
      )}
    </div>
  )
}
