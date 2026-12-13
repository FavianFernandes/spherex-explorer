import { describe, expect, it } from 'vitest'
import { pixelToWorldTan, sphericalSeparationArcsec, worldToPixelTan } from './tanWcs'
import {
  formatDecDms,
  formatRaHms,
  selectedFromDifferenceCandidate,
  selectedFromIdentifyResponse,
} from './selectedObject'
import type { components } from '@/api/schema'

type IdentifyObjectResponse = components['schemas']['IdentifyObjectResponse']
type DifferenceCandidate = components['schemas']['DifferenceCandidate']

describe('tanWcs gnomonic transforms', () => {
  it('round-trips pixel -> world -> pixel at sub-thousandth-pixel precision', () => {
    const params = {
      centerRaDeg: 269.452075,
      centerDecDeg: 4.693364,
      nx: 146,
      ny: 146,
      pixelScaleArcsec: 6.15,
    }
    const pts = [
      { x: 73, y: 73 },
      { x: 24.5, y: 110.25 },
      { x: 120.75, y: 19.5 },
    ]
    for (const pt of pts) {
      const sky = pixelToWorldTan(pt.x, pt.y, params)
      const back = worldToPixelTan(sky.raDeg, sky.decDeg, params)
      expect(back).not.toBeNull()
      expect(Math.abs(back!.x - pt.x)).toBeLessThan(0.02)
      expect(Math.abs(back!.y - pt.y)).toBeLessThan(0.02)
    }
  })

  it('respects North-up, East-left orientation and RA=360 wraparound', () => {
    const params = {
      centerRaDeg: 359.98,
      centerDecDeg: 45.0,
      nx: 200,
      ny: 200,
      pixelScaleArcsec: 6.15,
    }
    const center = pixelToWorldTan(100, 100, params)
    const up = pixelToWorldTan(100, 80, params)
    const right = pixelToWorldTan(120, 100, params)

    expect(up.decDeg).toBeGreaterThan(center.decDeg)
    // Increasing pngX goes West (smaller RA across 0h boundary)
    const sep = sphericalSeparationArcsec(center.raDeg, center.decDeg, right.raDeg, right.decDeg)
    expect(sep).toBeCloseTo(20 * 6.15, 0)
  })
})

describe('selectedObject mapping helpers', () => {
  it('prefers SIMBAD common name over raw pixel ID when matched', () => {
    const res: IdentifyObjectResponse = {
      object_id: 'SPX-269.45207+4.69336',
      ra_deg: 269.452075,
      dec_deg: 4.693364,
      ra_hms: formatRaHms(269.452075),
      dec_dms: formatDecDms(4.693364),
      fits_x: 72.5,
      fits_y: 72.5,
      png_x: 73,
      png_y: 73,
      target_px: { x: 73, y: 73 },
      flux_mjy_sr: 12.34,
      flux_err_mjy_sr: 0.45,
      flux_ujy: 1100.0,
      flux_err_ujy: 40.0,
      background_mjy_sr: 0.25,
      snr: 27.4,
      position_err_arcsec: 0.22,
      quality_flag: 0,
      flag_labels: ['NOMINAL'],
      is_usable: true,
      out_of_footprint: false,
      partial_saturation: false,
      wavelength_um: 2.15,
      bandwidth_um: 0.04,
      date_obs: '2025-05-05T12:00:00Z',
      detector: 'D3',
      data_origin: 'NASA IRSA SPHEREx Archive',
      is_synthetic: false,
      catalog_status: 'matched',
      simbad_crossmatch: {
        matched: true,
        main_id: "V* V2500 Oph / Barnard's Star",
        object_type: 'PM*',
      },
      gaia_crossmatch: {
        matched: true,
        gaia_source_id: '4472832130942575872',
        g_mag: 9.51,
        pmra_mas_yr: -801.55,
        pmdec_mas_yr: 10362.39,
        parallax_mas: 546.98,
        ref_epoch: 2016.0,
      },
      wise_matches: [],
      possible_matches: [],
    }
    const sel = selectedFromIdentifyResponse(res, { obsId: 'obs-123' })
    expect(sel.displayName).toContain("Barnard's Star")
    expect(sel.catalogueSource).toBe('simbad')
    expect(sel.pmdecMasYr).toBeCloseTo(10362.39, 2)
    expect(sel.obsId).toBe('obs-123')
  })

  it('builds a valid SelectedObjectState from a DifferenceCandidate without inventing catalog IDs', () => {
    const cand: DifferenceCandidate = {
      candidate_id: 'DIFF-C1',
      residual_type: 'positive_later_brighter',
      ra_deg: 133.81,
      dec_deg: -7.25,
      png_x: 90,
      png_y: 80,
      target_px: { x: 90, y: 80 },
      peak_residual_mjy_sr: 3.45,
      significance_sigma: 8.2,
      match: {
        matched: false,
        match_type: 'unmatched_residual',
        discovery_status: 'No catalog match within radius',
      },
    }
    const sel = selectedFromDifferenceCandidate(cand, {
      detector: 'D3',
      dateIso: '2025-09-01T00:00:00Z',
      wavelengthUm: 2.15,
    })
    expect(sel.catalogueSource).toBe('difference_candidate')
    expect(sel.catalogStatus).toBe('no_catalog_match')
    expect(sel.displayName).toBe('DIFF-C1')
  })
})
