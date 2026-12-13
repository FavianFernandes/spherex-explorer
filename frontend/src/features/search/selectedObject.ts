import type { components } from '@/api/schema'

type IdentifyObjectResponse = components['schemas']['IdentifyObjectResponse']
type DifferenceCandidate = components['schemas']['DifferenceCandidate']

export interface PossibleMatch {
  source: string
  identifier: string
  objectType?: string | null
  separationArcsec?: number | null
}

export interface SelectedObjectState {
  objectId: string
  displayName: string
  catalogueSource: 'gaia_dr3' | 'allwise' | 'simbad' | 'difference_candidate' | 'spherex_wcs'
  raDeg: number
  decDeg: number
  raHms: string
  decDms: string
  obsId?: string
  obsDate?: string
  detector?: string
  wavelengthUm?: number
  bandwidthUm?: number
  pixelPx?: { x: number; y: number }
  fluxMjySr?: number
  fluxErrMjySr?: number
  fluxUjy?: number
  fluxErrUjy?: number
  snr?: number
  qualityFlag?: number
  flagLabels?: string[]
  isUsable?: boolean
  partialSaturation?: boolean
  pmraMasYr?: number | null
  pmdecMasYr?: number | null
  parallaxMas?: number | null
  refEpoch?: number | null
  gMag?: number | null
  bpRp?: number | null
  w1Mag?: number | null
  w2Mag?: number | null
  w3Mag?: number | null
  w4Mag?: number | null
  simbadMainId?: string | null
  simbadObjectType?: string | null
  catalogStatus?: 'matched' | 'ambiguous' | 'no_catalog_match'
  possibleMatches?: PossibleMatch[]
  dataOrigin?: string
}

export function formatRaHms(raDeg: number): string {
  const norm = ((raDeg % 360) + 360) % 360
  const totalSec = (norm / 15) * 3600
  const h = Math.floor(totalSec / 3600) % 24
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`
}

export function formatDecDms(decDeg: number): string {
  const sign = decDeg < 0 ? '-' : '+'
  const absDeg = Math.abs(decDeg)
  const totalSec = absDeg * 3600
  const d = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${sign}${String(d).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`
}

export function selectedFromIdentifyResponse(
  res: IdentifyObjectResponse,
  obsMeta?: { obsId?: string },
  preferredSource?: {
    catalogueSource?: SelectedObjectState['catalogueSource']
    displayName?: string
  },
): SelectedObjectState {
  const simbad = (res.simbad_crossmatch ?? null) as {
    matched?: boolean
    main_id?: string | null
    object_type?: string | null
  } | null
  const gaia = (res.gaia_crossmatch ?? null) as {
    matched?: boolean
    gaia_source_id?: string | null
    pmra_mas_yr?: number | null
    pmdec_mas_yr?: number | null
    parallax_mas?: number | null
    ref_epoch?: number | null
    g_mag?: number | null
    bp_rp?: number | null
  } | null
  const wiseList = (res.wise_matches ?? []) as Array<{
    designation?: string
    w1_mag?: number | null
    w2_mag?: number | null
    w3_mag?: number | null
    w4_mag?: number | null
  }>
  const wise0 = wiseList[0]
  const rawPossible = (res.possible_matches ?? []) as Array<{
    source?: string
    identifier?: string
    object_type?: string | null
    separation_arcsec?: number | null
  }>

  const simbadName = simbad?.matched && simbad.main_id ? simbad.main_id : null
  const gaiaName = gaia?.matched && gaia.gaia_source_id ? `Gaia DR3 ${gaia.gaia_source_id}` : null
  const wiseName = wise0?.designation ? `AllWISE ${wise0.designation}` : null

  const statusRaw = res.catalog_status
  const catalogStatus: SelectedObjectState['catalogStatus'] =
    statusRaw === 'ambiguous'
      ? 'ambiguous'
      : statusRaw === 'matched' || gaia?.matched || wiseList.length > 0 || simbad?.matched
      ? 'matched'
      : 'no_catalog_match'

  const catalogueSource: SelectedObjectState['catalogueSource'] =
    preferredSource?.catalogueSource ??
    (simbadName
      ? 'simbad'
      : gaia?.matched
      ? 'gaia_dr3'
      : wise0
      ? 'allwise'
      : 'spherex_wcs')

  const displayName =
    preferredSource?.displayName ||
    simbadName ||
    gaiaName ||
    wiseName ||
    res.object_id

  return {
    objectId: gaia?.gaia_source_id ? `GAIA-${gaia.gaia_source_id}` : wise0?.designation ?? res.object_id,
    displayName,
    catalogueSource,
    raDeg: res.ra_deg,
    decDeg: res.dec_deg,
    raHms: res.ra_hms,
    decDms: res.dec_dms,
    obsId: obsMeta?.obsId,
    obsDate: res.date_obs,
    detector: `D${res.detector.replace(/^D/i, '')}`,
    wavelengthUm: res.wavelength_um,
    bandwidthUm: res.bandwidth_um,
    pixelPx: res.target_px,
    fluxMjySr: res.flux_mjy_sr,
    fluxErrMjySr: res.flux_err_mjy_sr,
    fluxUjy: res.flux_ujy,
    fluxErrUjy: res.flux_err_ujy,
    snr: res.snr,
    qualityFlag: res.quality_flag,
    flagLabels: res.flag_labels,
    isUsable: res.is_usable,
    partialSaturation: res.partial_saturation,
    pmraMasYr: gaia?.pmra_mas_yr ?? null,
    pmdecMasYr: gaia?.pmdec_mas_yr ?? null,
    parallaxMas: gaia?.parallax_mas ?? null,
    refEpoch: gaia?.ref_epoch ?? null,
    gMag: gaia?.g_mag ?? null,
    bpRp: gaia?.bp_rp ?? null,
    w1Mag: wise0?.w1_mag ?? null,
    w2Mag: wise0?.w2_mag ?? null,
    w3Mag: wise0?.w3_mag ?? null,
    w4Mag: wise0?.w4_mag ?? null,
    simbadMainId: simbadName,
    simbadObjectType: simbad?.object_type ?? null,
    catalogStatus,
    possibleMatches: rawPossible.map((m) => ({
      source: m.source || 'Catalog',
      identifier: m.identifier || 'Unknown',
      objectType: m.object_type ?? null,
      separationArcsec: m.separation_arcsec ?? null,
    })),
    dataOrigin: res.data_origin ?? undefined,
  }
}

export function selectedFromDifferenceCandidate(
  cand: DifferenceCandidate,
  meta?: { detector?: string; dateIso?: string; wavelengthUm?: number },
): SelectedObjectState {
  const gaiaId = cand.match.gaia_source_id
  return {
    objectId: cand.candidate_id,
    displayName: gaiaId ? `Gaia DR3 ${gaiaId} (${cand.candidate_id})` : cand.candidate_id,
    catalogueSource: 'difference_candidate',
    raDeg: cand.ra_deg,
    decDeg: cand.dec_deg,
    raHms: formatRaHms(cand.ra_deg),
    decDms: formatDecDms(cand.dec_deg),
    obsDate: meta?.dateIso,
    detector: meta?.detector,
    wavelengthUm: meta?.wavelengthUm,
    pixelPx: cand.target_px,
    fluxMjySr: cand.peak_residual_mjy_sr,
    snr: cand.significance_sigma,
    catalogStatus: gaiaId ? 'matched' : 'no_catalog_match',
  }
}
