import { useEffect, useRef, useState } from 'react'
import type { PointerEvent, WheelEvent, MouseEvent } from 'react'
import { ZoomIn, ZoomOut, RotateCcw, Crosshair, X } from 'lucide-react'
import { resolveApiUrl } from '@/api/baseUrl'
import type { components } from '@/api/schema'
import { formatDecDms, formatRaHms, type SelectedObjectState } from './selectedObject'
import { pixelToWorldTan, worldToPixelTan } from './tanWcs'

type PixelPoint = components['schemas']['PixelPoint']

export type OverlayMarker = {
  id: string
  x: number
  y: number
  kind: 'gaia' | 'wise'
  label?: string
  raDeg?: number
  decDeg?: number
  gMag?: number | null
  bpRp?: number | null
  parallaxMas?: number | null
  pmraMasYr?: number | null
  pmdecMasYr?: number | null
  refEpoch?: number | null
  w1Mag?: number | null
  w2Mag?: number | null
  w3Mag?: number | null
  w4Mag?: number | null
}

type Props = {
  imageUrl: string
  targetPx?: PixelPoint
  selectedPx?: PixelPoint | null
  selectedObject?: SelectedObjectState | null
  centerRa?: number
  centerDec?: number
  fovArcmin?: number
  title: string
  detector?: string
  dateObs?: string
  pixelScale?: number
  orientation?: { north: string; east: string }
  overlayMarkers?: OverlayMarker[]
  identifiedObject?: {
    object_id: string
    ra_deg: number
    dec_deg: number
    ra_hms: string
    dec_dms: string
    snr: number
    flux_mjy_sr: number
    target_px?: PixelPoint
  } | null
  onIdentify?: (x: number, y: number, width: number, height: number) => void
  onViewSpectrum?: () => void
  onSelectOverlayMarker?: (marker: OverlayMarker, width: number, height: number) => void
  onClearSelection?: () => void
}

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

type HoverReadout = {
  canvasX: number
  canvasY: number
  canvasWidth: number
  imgX: number
  imgY: number
  raDeg?: number
  decDeg?: number
  marker: OverlayMarker | null
}

function fmtOpt(val: number | null | undefined, digits = 2, unit = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  return `${val.toFixed(digits)}${unit ? ` ${unit}` : ''}`
}

export default function SkyViewer({
  imageUrl,
  targetPx,
  selectedPx,
  selectedObject,
  centerRa,
  centerDec,
  pixelScale = 6.15,
  title,
  detector,
  dateObs,
  orientation = { north: 'up', east: 'left' },
  overlayMarkers = [],
  identifiedObject,
  onIdentify,
  onViewSpectrum,
  onSelectOverlayMarker,
  onClearSelection,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const view = useRef<ViewTransform>({ zoom: 1, x: 0, y: 0 })
  const imageBoxRef = useRef<ImageDrawBox | null>(null)
  const redraw = useRef<() => void>(() => {})
  const drag = useRef({ active: false, moved: false, x: 0, y: 0 })
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [hoverInfo, setHoverInfo] = useState<HoverReadout | null>(null)

  const resolvedImageUrl = resolveApiUrl(imageUrl)
  const imageError = Boolean(resolvedImageUrl && failedUrl === resolvedImageUrl)
  const activeSelPx = selectedPx ?? selectedObject?.pixelPx ?? identifiedObject?.target_px ?? null

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    let image: HTMLImageElement | null = null
    let loaded = false
    let loadFailed = false
    let dpr = window.devicePixelRatio || 1

    const draw = () => {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (!width || !height) return

      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.fillStyle = '#050a16'
      context.fillRect(0, 0, width, height)

      if (!loaded || !image) {
        imageBoxRef.current = null
        context.fillStyle = '#9aa9c2'
        context.font = '14px Inter, sans-serif'
        context.textAlign = 'center'
        context.fillText(
          loadFailed ? 'Observation FITS preview unavailable (retrying...)' : 'Loading SPHEREx infrared observation...',
          width / 2,
          height / 2,
        )
        return
      }

      const fit = Math.min(width / image.width, height / image.height)
      const scale = fit * view.current.zoom
      const drawWidth = image.width * scale
      const drawHeight = image.height * scale
      const x = (width - drawWidth) / 2 + view.current.x
      const y = (height - drawHeight) / 2 + view.current.y
      imageBoxRef.current = {
        x,
        y,
        drawWidth,
        drawHeight,
        imgWidth: image.width,
        imgHeight: image.height,
        scale,
      }

      context.imageSmoothingEnabled = false
      context.drawImage(image, x, y, drawWidth, drawHeight)

      // Orientation Compass (North / East) in top-left corner
      context.save()
      context.strokeStyle = 'rgba(255, 255, 255, 0.4)'
      context.fillStyle = '#38bdf8'
      context.font = '10px monospace'
      context.lineWidth = 1.5
      context.beginPath()
      context.moveTo(25, 40)
      context.lineTo(25, 18)
      context.stroke()
      context.fillText('N', 22, 14)
      context.beginPath()
      context.moveTo(25, 40)
      context.lineTo(47, 40)
      context.stroke()
      context.fillText('E', 50, 43)
      context.restore()

      // Original search target reticle (cyan)
      if (targetPx) {
        const tx = x + targetPx.x * scale
        const ty = y + targetPx.y * scale
        context.strokeStyle = '#22d3ee'
        context.lineWidth = 1.4
        context.beginPath()
        context.moveTo(tx - 12, ty)
        context.lineTo(tx + 12, ty)
        context.moveTo(tx, ty - 12)
        context.lineTo(tx, ty + 12)
        context.arc(tx, ty, 7, 0, Math.PI * 2)
        context.stroke()
      }

      // Catalogue Overlays (Gaia DR3 blue circles, AllWISE amber circles)
      for (const marker of overlayMarkers) {
        const mx = x + marker.x * scale
        const my = y + marker.y * scale
        const isHovered = hoverInfo?.marker?.id === marker.id && hoverInfo?.marker?.kind === marker.kind
        const isSelectedMarker =
          selectedObject?.objectId === `GAIA-${marker.id}` ||
          selectedObject?.objectId === marker.id

        context.beginPath()
        context.arc(mx, my, isHovered || isSelectedMarker ? 8 : 6, 0, Math.PI * 2)
        context.fillStyle =
          marker.kind === 'gaia'
            ? isHovered ? 'rgba(59,130,246,0.45)' : 'rgba(59,130,246,0.22)'
            : isHovered ? 'rgba(245,158,11,0.45)' : 'rgba(245,158,11,0.22)'
        context.strokeStyle = marker.kind === 'gaia' ? '#60a5fa' : '#fbbf24'
        context.lineWidth = isHovered || isSelectedMarker ? 2.2 : 1.4
        context.fill()
        context.stroke()
      }

      // Selected object clear ring & open crosshair (emerald)
      const projectedSelPx =
        selectedPx ??
        (selectedObject && centerRa !== undefined && centerDec !== undefined
          ? worldToPixelTan(selectedObject.raDeg, selectedObject.decDeg, {
              centerRaDeg: centerRa,
              centerDecDeg: centerDec,
              nx: image.width,
              ny: image.height,
              pixelScaleArcsec: pixelScale,
            })
          : null) ??
        activeSelPx
      if (projectedSelPx) {
        const ix = x + projectedSelPx.x * scale
        const iy = y + projectedSelPx.y * scale
        context.strokeStyle = '#34d399'
        context.lineWidth = 2.0
        context.beginPath()
        context.arc(ix, iy, 11, 0, Math.PI * 2)
        context.moveTo(ix - 17, iy)
        context.lineTo(ix - 7, iy)
        context.moveTo(ix + 7, iy)
        context.lineTo(ix + 17, iy)
        context.moveTo(ix, iy - 17)
        context.lineTo(ix, iy - 7)
        context.moveTo(ix, iy + 7)
        context.lineTo(ix, iy + 17)
        context.stroke()
      }
    }

    redraw.current = draw

    const resize = () => {
      dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(canvas.clientWidth * dpr)
      canvas.height = Math.round(canvas.clientHeight * dpr)
      draw()
    }

    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    if (resolvedImageUrl) {
      image = new Image()
      image.onload = () => {
        loaded = true
        loadFailed = false
        setFailedUrl((prev) => (prev === resolvedImageUrl ? null : prev))
        draw()
      }
      image.onerror = () => {
        loaded = false
        loadFailed = true
        setFailedUrl(resolvedImageUrl)
        draw()
      }
      image.src = resolvedImageUrl
    } else {
      draw()
    }

    return () => {
      observer.disconnect()
      if (image) {
        image.onload = null
        image.onerror = null
      }
    }
  }, [
    resolvedImageUrl,
    targetPx,
    selectedPx,
    selectedObject,
    centerRa,
    centerDec,
    pixelScale,
    overlayMarkers,
    activeSelPx,
    hoverInfo?.marker?.id,
    hoverInfo?.marker?.kind,
  ])

  function findClosestMarker(canvasX: number, canvasY: number, box: ImageDrawBox): OverlayMarker | null {
    let best: OverlayMarker | null = null
    let bestDist = 10.0 // screen pixels hit radius
    for (const marker of overlayMarkers) {
      const mx = box.x + marker.x * box.scale
      const my = box.y + marker.y * box.scale
      const d = Math.hypot(canvasX - mx, canvasY - my)
      if (d <= bestDist) {
        bestDist = d
        best = marker
      }
    }
    return best
  }

  function zoomBy(factor: number) {
    view.current.zoom = Math.max(0.5, Math.min(8, view.current.zoom * factor))
    redraw.current()
  }

  function handleWheel(event: WheelEvent<HTMLCanvasElement>) {
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const mx = event.clientX - rect.left - rect.width / 2
    const my = event.clientY - rect.top - rect.height / 2
    const oldZoom = view.current.zoom
    const nextZoom = Math.max(
      0.5,
      Math.min(8, oldZoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)),
    )
    const ratio = nextZoom / oldZoom
    view.current.x = mx - (mx - view.current.x) * ratio
    view.current.y = my - (my - view.current.y) * ratio
    view.current.zoom = nextZoom
    redraw.current()
  }

  function handlePointerDown(event: PointerEvent<HTMLCanvasElement>) {
    drag.current = {
      active: true,
      moved: false,
      x: event.clientX,
      y: event.clientY,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handlePointerMove(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const canvasX = event.clientX - rect.left
    const canvasY = event.clientY - rect.top

    if (drag.current.active) {
      const dx = event.clientX - drag.current.x
      const dy = event.clientY - drag.current.y
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.current.moved = true
      view.current.x += dx
      view.current.y += dy
      drag.current.x = event.clientX
      drag.current.y = event.clientY
      redraw.current()
    }

    const box = imageBoxRef.current
    if (
      box &&
      box.drawWidth > 0 &&
      box.drawHeight > 0 &&
      canvasX >= box.x &&
      canvasX <= box.x + box.drawWidth &&
      canvasY >= box.y &&
      canvasY <= box.y + box.drawHeight
    ) {
      const imgX = ((canvasX - box.x) / box.drawWidth) * box.imgWidth
      const imgY = ((canvasY - box.y) / box.drawHeight) * box.imgHeight
      const marker = findClosestMarker(canvasX, canvasY, box)
      let raDeg: number | undefined
      let decDeg: number | undefined
      if (centerRa !== undefined && centerDec !== undefined) {
        const sky = pixelToWorldTan(imgX, imgY, {
          centerRaDeg: centerRa,
          centerDecDeg: centerDec,
          nx: box.imgWidth,
          ny: box.imgHeight,
          pixelScaleArcsec: pixelScale,
        })
        raDeg = sky.raDeg
        decDeg = sky.decDeg
      }
      setHoverInfo({ canvasX, canvasY, canvasWidth: rect.width, imgX, imgY, raDeg, decDeg, marker })
    } else {
      setHoverInfo(null)
    }
  }

  function handleClick(event: MouseEvent<HTMLCanvasElement>) {
    if (drag.current.moved || !resolvedImageUrl || imageError) return
    const rect = event.currentTarget.getBoundingClientRect()
    const canvasX = event.clientX - rect.left
    const canvasY = event.clientY - rect.top
    const box = imageBoxRef.current
    if (!box || box.drawWidth <= 0 || box.drawHeight <= 0) return

    if (
      canvasX < box.x ||
      canvasX > box.x + box.drawWidth ||
      canvasY < box.y ||
      canvasY > box.y + box.drawHeight
    ) {
      return
    }

    const marker = findClosestMarker(canvasX, canvasY, box)
    if (marker && onSelectOverlayMarker) {
      onSelectOverlayMarker(marker, box.imgWidth, box.imgHeight)
      return
    }

    if (!onIdentify) return
    const imgX = ((canvasX - box.x) / box.drawWidth) * box.imgWidth
    const imgY = ((canvasY - box.y) / box.drawHeight) * box.imgHeight
    onIdentify(imgX, imgY, box.imgWidth, box.imgHeight)
  }

  const hoveredMarker = hoverInfo?.marker ?? null
  const selBannerName = selectedObject?.displayName ?? identifiedObject?.object_id
  const selBannerRa = selectedObject?.raDeg ?? identifiedObject?.ra_deg
  const selBannerDec = selectedObject?.decDeg ?? identifiedObject?.dec_deg

  return (
    <div ref={containerRef} className="overflow-hidden rounded-2xl border border-observatory-border bg-[#050a16] shadow-xl">
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between border-b border-observatory-border/80 bg-observatory-surface/80 px-4 py-3 gap-2">
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs font-semibold text-white break-all">{title}</span>
          {detector && (
            <span className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-observatory-cyan">
              {detector}
            </span>
          )}
          {dateObs && (
            <span className="text-xs text-observatory-muted">
              {new Date(dateObs).toLocaleDateString()}
            </span>
          )}
        </div>

        {/* Viewer Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            title="Zoom In"
            className="flex h-7 w-7 items-center justify-center rounded border border-observatory-border bg-slate-800/50 text-slate-300 hover:border-cyan-500/50 hover:text-white transition"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.25)}
            title="Zoom Out"
            className="flex h-7 w-7 items-center justify-center rounded border border-observatory-border bg-slate-800/50 text-slate-300 hover:border-cyan-500/50 hover:text-white transition"
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            onClick={() => {
              view.current = { zoom: 1, x: 0, y: 0 }
              redraw.current()
            }}
            title="Reset View"
            className="flex h-7 w-7 items-center justify-center rounded border border-observatory-border bg-slate-800/50 text-slate-300 hover:border-cyan-500/50 hover:text-white transition"
          >
            <RotateCcw size={13} />
          </button>
        </div>
      </div>

      {/* Canvas + Interactive Hover Tooltip */}
      <div className="relative">
        {resolvedImageUrl && !imageError ? (
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={`Observation preview: ${title}. Drag to pan, scroll to zoom, hover for WCS coordinates or click to select an object.`}
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverInfo(null)}
            onPointerUp={() => { drag.current.active = false }}
            onPointerCancel={() => { drag.current.active = false }}
            onClick={handleClick}
            className="h-[460px] w-full touch-none cursor-crosshair block"
          />
        ) : (
          <div className="flex h-[460px] items-center justify-center p-8 text-center">
            <p className="text-sm text-observatory-muted">
              {imageError ? 'Observation FITS preview could not be loaded' : 'No preview observation selected'}
            </p>
          </div>
        )}

        {/* Interactive Catalogue Marker Tooltip (only for hovered Gaia DR3 / AllWISE source) */}
        {hoverInfo && hoveredMarker && (
          <div
            className="pointer-events-none absolute z-20 max-w-[270px] rounded-lg border border-cyan-500/50 bg-[#050914]/95 px-3 py-2 text-[11px] shadow-xl backdrop-blur"
            style={{
              left: `${Math.max(8, Math.min(hoverInfo.canvasX + 14, hoverInfo.canvasWidth - 280))}px`,
              top: `${Math.max(10, hoverInfo.canvasY - 16)}px`,
            }}
          >
            <p className={`font-mono font-bold ${hoveredMarker.kind === 'gaia' ? 'text-blue-300' : 'text-amber-300'}`}>
              {hoveredMarker.kind === 'gaia' ? `Gaia DR3 ${hoveredMarker.id}` : `AllWISE ${hoveredMarker.id}`}
            </p>
            {hoveredMarker.label && !hoveredMarker.label.includes(hoveredMarker.id) && (
              <p className="text-white font-semibold">{hoveredMarker.label}</p>
            )}
            <p className="mt-0.5 font-mono text-[10px] text-slate-300">
              RA {hoveredMarker.raDeg !== undefined ? hoveredMarker.raDeg.toFixed(6) : '—'}° · Dec{' '}
              {hoveredMarker.decDeg !== undefined ? hoveredMarker.decDeg.toFixed(6) : '—'}°
            </p>
            {hoveredMarker.kind === 'gaia' ? (
              <div className="mt-1 space-y-0.5 font-mono text-[10px] text-slate-300 border-t border-slate-800 pt-1">
                <p>
                  G: <span className="text-white">{fmtOpt(hoveredMarker.gMag, 2)} mag</span> · Plx:{' '}
                  <span className="text-white">{fmtOpt(hoveredMarker.parallaxMas, 2, 'mas')}</span>
                </p>
                <p>
                  PM: ({fmtOpt(hoveredMarker.pmraMasYr, 2)}, {fmtOpt(hoveredMarker.pmdecMasYr, 2)}) mas/yr
                </p>
              </div>
            ) : (
              <div className="mt-1 font-mono text-[10px] text-slate-300 border-t border-slate-800 pt-1">
                <p>W1: {fmtOpt(hoveredMarker.w1Mag, 2)} · W2: {fmtOpt(hoveredMarker.w2Mag, 2)}</p>
                <p>W3: {fmtOpt(hoveredMarker.w3Mag, 2)} · W4: {fmtOpt(hoveredMarker.w4Mag, 2)}</p>
              </div>
            )}
            <p className="mt-1 text-[10px] text-emerald-300">Click marker to select &amp; inspect</p>
          </div>
        )}
      </div>

      {/* Selected Object HUD Banner */}
      {selBannerName && selBannerRa !== undefined && selBannerDec !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-emerald-500/30 bg-emerald-950/25 px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-emerald-300 font-mono">
            <Crosshair size={14} />
            <span className="font-semibold text-white">{selBannerName}</span>
            <span>RA {selBannerRa.toFixed(6)}° ({selectedObject?.raHms ?? formatRaHms(selBannerRa)})</span>
            <span>Dec {selBannerDec.toFixed(6)}° ({selectedObject?.decDms ?? formatDecDms(selBannerDec)})</span>
          </div>
          <div className="flex items-center gap-3 font-mono text-slate-300">
            {selectedObject?.fluxUjy !== undefined && (
              <span>{selectedObject.fluxUjy.toFixed(1)} µJy</span>
            )}
            {selectedObject?.snr !== undefined && (
              <span>SNR {selectedObject.snr.toFixed(1)}</span>
            )}
            {onViewSpectrum && selectedObject && (
              <button type="button" onClick={onViewSpectrum}
                className="rounded bg-cyan-600 px-2 py-1 text-xs font-semibold text-white hover:bg-cyan-500">
                View spectrum
              </button>
            )}
            {onClearSelection && (
              <button
                type="button"
                onClick={onClearSelection}
                className="flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-200 hover:border-red-400 hover:text-red-300 transition"
              >
                <X size={11} /> Clear
              </button>
            )}
          </div>
        </div>
      )}

      {/* Footer Info Bar */}
      <div className="flex flex-wrap items-center justify-between border-t border-observatory-border/70 bg-[#060c1c] px-4 py-2 text-[11px] text-observatory-muted gap-2">
        <div className="flex flex-wrap items-center gap-4">
          <span className="flex items-center gap-1.5"><span className="text-cyan-400 font-bold">⊕</span> Search Target</span>
          <span className="flex items-center gap-1.5"><span className="text-emerald-400 font-bold">◎</span> Selected Source</span>
          <span className="flex items-center gap-1.5"><span className="text-blue-400">○</span> Gaia DR3 ({overlayMarkers.filter(m => m.kind === 'gaia').length})</span>
          <span className="flex items-center gap-1.5"><span className="text-amber-400">○</span> WISE ({overlayMarkers.filter(m => m.kind === 'wise').length})</span>
          <span>Scale: ~{pixelScale}"/px</span>
          <span>Orientation: N={orientation.north}, E={orientation.east}</span>
        </div>
        <div className="font-mono text-[10px] text-slate-300">
          {hoverInfo ? (
            hoverInfo.raDeg !== undefined && hoverInfo.decDeg !== undefined ? (
              <span>
                RA {hoverInfo.raDeg.toFixed(5)}° Dec {hoverInfo.decDeg.toFixed(5)}° · px ({hoverInfo.imgX.toFixed(1)}, {hoverInfo.imgY.toFixed(1)})
              </span>
            ) : (
              <span>px ({hoverInfo.imgX.toFixed(1)}, {hoverInfo.imgY.toFixed(1)})</span>
            )
          ) : (
            'Hover for WCS RA/Dec · Click any source to select'
          )}
        </div>
      </div>
    </div>
  )
}
