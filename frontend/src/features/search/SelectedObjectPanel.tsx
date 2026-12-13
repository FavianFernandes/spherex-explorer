import { Crosshair, Sparkles, X, AlertTriangle, CheckCircle2 } from 'lucide-react'
import type { SelectedObjectState } from './selectedObject'

type Props = {
  selectedObject: SelectedObjectState | null
  searchRa: number
  searchDec: number
  onViewSpectrum: () => void
  onClearSelection: () => void
}

function fmtNum(val: number | null | undefined, digits = 3, unit = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—'
  return `${val.toFixed(digits)}${unit ? ` ${unit}` : ''}`
}

export default function SelectedObjectPanel({
  selectedObject,
  searchRa,
  searchDec,
  onViewSpectrum,
  onClearSelection,
}: Props) {
  if (!selectedObject) {
    return (
      <div className="rounded-2xl border border-observatory-border bg-observatory-surface/90 p-4 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 font-heading text-xs font-bold uppercase tracking-wider text-slate-300">
            <Crosshair size={13} className="text-observatory-cyan" />
            Selected Object
          </h3>
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-400">
            Search Default
          </span>
        </div>
        <p className="text-xs text-observatory-muted">
          No source clicked yet. Analysis defaults to the original search center (
          <span className="font-mono text-slate-300">
            {searchRa.toFixed(5)}°, {searchDec.toFixed(5)}°
          </span>
          ).
        </p>
        <p className="text-[11px] text-cyan-300/80">
          Click any star, galaxy, or Gaia/AllWISE marker in the image to investigate it.
        </p>
      </div>
    )
  }

  const sourceBadge =
    selectedObject.catalogueSource === 'gaia_dr3'
      ? 'Gaia DR3'
      : selectedObject.catalogueSource === 'allwise'
      ? 'AllWISE'
      : selectedObject.catalogueSource === 'simbad'
      ? 'SIMBAD / Multi-Catalog'
      : selectedObject.catalogueSource === 'difference_candidate'
      ? 'Difference Candidate'
      : 'SPHEREx WCS Position'

  return (
    <div className="rounded-2xl border border-emerald-500/40 bg-observatory-surface/95 p-4 space-y-3 shadow-lg shadow-emerald-950/20">
      <div className="flex items-start justify-between gap-2 border-b border-observatory-border/60 pb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
            <Crosshair size={12} />
            Selected Object
          </div>
          <h3 className="mt-0.5 truncate font-mono text-sm font-bold text-white" title={selectedObject.displayName}>
            {selectedObject.displayName}
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
              {sourceBadge}
            </span>
            {selectedObject.catalogStatus === 'no_catalog_match' && (
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                No catalogue match
              </span>
            )}
            {selectedObject.catalogStatus === 'ambiguous' && (
              <span className="flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                <AlertTriangle size={10} /> Ambiguous match
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onClearSelection}
          title="Clear Selection"
          className="flex items-center gap-1 rounded-lg border border-observatory-border bg-[#07101e] px-2 py-1 text-[11px] text-slate-300 hover:border-red-500/50 hover:text-red-300 transition shrink-0"
        >
          <X size={12} />
          Clear
        </button>
      </div>

      {/* Coordinates & SIMBAD */}
      <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] p-2">
          <p className="text-[10px] text-observatory-muted">RA (ICRS)</p>
          <p className="text-cyan-300 font-semibold">{selectedObject.raDeg.toFixed(6)}°</p>
          <p className="text-[10px] text-slate-400">{selectedObject.raHms}</p>
        </div>
        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] p-2">
          <p className="text-[10px] text-observatory-muted">Dec (ICRS)</p>
          <p className="text-cyan-300 font-semibold">{selectedObject.decDeg.toFixed(6)}°</p>
          <p className="text-[10px] text-slate-400">{selectedObject.decDms}</p>
        </div>
      </div>

      {selectedObject.simbadMainId && (
        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] px-2.5 py-2 text-xs">
          <span className="text-observatory-muted">SIMBAD: </span>
          <span className="font-semibold text-white">{selectedObject.simbadMainId}</span>
          {selectedObject.simbadObjectType && (
            <span className="ml-1.5 text-[11px] text-cyan-300">({selectedObject.simbadObjectType})</span>
          )}
        </div>
      )}

      {/* SPHEREx Photometry */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] p-2">
          <p className="text-[10px] text-observatory-muted">SPHEREx Flux / SB</p>
          {selectedObject.fluxUjy !== undefined ? (
            <>
              <p className="font-mono text-white font-semibold">
                {selectedObject.fluxUjy.toFixed(1)} µJy
                {selectedObject.fluxErrUjy !== undefined && (
                  <span className="text-[10px] text-slate-400"> ± {selectedObject.fluxErrUjy.toFixed(1)}</span>
                )}
              </p>
              <p className="font-mono text-[10px] text-slate-400">
                {fmtNum(selectedObject.fluxMjySr, 4, 'MJy/sr')}
              </p>
            </>
          ) : selectedObject.fluxMjySr !== undefined ? (
            <p className="font-mono text-white font-semibold">
              {fmtNum(selectedObject.fluxMjySr, 4, 'MJy/sr')}
            </p>
          ) : (
            <p className="font-mono text-slate-400">—</p>
          )}
        </div>

        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] p-2">
          <p className="text-[10px] text-observatory-muted">Detector / Band</p>
          <p className="font-mono text-white font-semibold">
            {selectedObject.detector || '—'}
            {selectedObject.wavelengthUm ? ` · ${selectedObject.wavelengthUm.toFixed(3)} µm` : ''}
          </p>
          <p className="text-[10px] text-slate-400">
            {selectedObject.obsDate ? new Date(selectedObject.obsDate).toLocaleDateString() : 'Date N/A'}
          </p>
        </div>
      </div>

      {/* Catalogue Magnitudes & Astrometry */}
      {(selectedObject.gMag != null ||
        selectedObject.w1Mag != null ||
        selectedObject.pmraMasYr != null ||
        selectedObject.parallaxMas != null) && (
        <div className="rounded-lg border border-observatory-border/60 bg-[#07101e] p-2.5 space-y-1 text-[11px] font-mono">
          {(selectedObject.gMag != null || selectedObject.parallaxMas != null) && (
            <div className="flex flex-wrap justify-between gap-2 text-blue-300">
              <span>Gaia G: {fmtNum(selectedObject.gMag, 2)}</span>
              <span>Plx: {fmtNum(selectedObject.parallaxMas, 2, 'mas')}</span>
            </div>
          )}
          {(selectedObject.pmraMasYr != null || selectedObject.pmdecMasYr != null) && (
            <div className="text-slate-300">
              PM: ({fmtNum(selectedObject.pmraMasYr, 2)}, {fmtNum(selectedObject.pmdecMasYr, 2)}) mas/yr
            </div>
          )}
          {(selectedObject.w1Mag != null || selectedObject.w2Mag != null) && (
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-amber-300">
              <span>W1: {fmtNum(selectedObject.w1Mag, 2)}</span>
              <span>W2: {fmtNum(selectedObject.w2Mag, 2)}</span>
              <span>W3: {fmtNum(selectedObject.w3Mag, 2)}</span>
              <span>W4: {fmtNum(selectedObject.w4Mag, 2)}</span>
            </div>
          )}
        </div>
      )}

      {/* Measurement Quality */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-observatory-border/50 bg-[#07101e] px-2.5 py-1.5 text-[11px]">
        <span className="flex items-center gap-1 text-slate-300">
          {selectedObject.isUsable === false ? (
            <>
              <AlertTriangle size={12} className="text-amber-400" />
              Flagged / Unusable ({selectedObject.flagLabels?.join(', ') || 'FLAGGED'})
            </>
          ) : (
            <>
              <CheckCircle2 size={12} className="text-emerald-400" />
              {selectedObject.partialSaturation
                ? 'Core saturated (wing aperture)'
                : `Quality OK${selectedObject.snr !== undefined ? ` · SNR ${selectedObject.snr.toFixed(1)}` : ''}`}
            </>
          )}
        </span>
      </div>

      {/* Possible / Ambiguous Matches */}
      {selectedObject.possibleMatches && selectedObject.possibleMatches.length > 1 && (
        <details className="rounded-lg border border-observatory-border/60 bg-[#07101e] px-2.5 py-1.5 text-[11px]">
          <summary className="cursor-pointer font-semibold text-slate-300">
            Nearby catalogue matches ({selectedObject.possibleMatches.length})
          </summary>
          <ul className="mt-1.5 space-y-1 font-mono text-[10px] text-slate-400">
            {selectedObject.possibleMatches.map((m, idx) => (
              <li key={`${m.source}-${m.identifier}-${idx}`} className="flex justify-between gap-2">
                <span className="truncate">
                  {m.source}: {m.identifier}
                  {m.objectType ? ` (${m.objectType})` : ''}
                </span>
                <span className="shrink-0 text-cyan-300">
                  {m.separationArcsec != null ? `${m.separationArcsec.toFixed(2)}"` : '—'}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <button
        type="button"
        onClick={onViewSpectrum}
        className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 px-3 py-2 text-xs font-semibold text-white shadow hover:from-emerald-500 hover:to-cyan-500 transition"
      >
        <Sparkles size={13} />
        View Spectrum for Selected Object
      </button>
    </div>
  )
}
