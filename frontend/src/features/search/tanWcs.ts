/**
 * Exact client-side gnomonic (RA---TAN / DEC--TAN) North-up, East-left WCS helper
 * matching backend `build_north_up_wcs` and PNG top-left pixel-center convention.
 */

export interface TanWcsParams {
  centerRaDeg: number
  centerDecDeg: number
  nx: number
  ny: number
  pixelScaleArcsec: number
}

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

export function pixelToWorldTan(
  pngX: number,
  pngY: number,
  params: TanWcsParams,
): { raDeg: number; decDeg: number } {
  const { centerRaDeg, centerDecDeg, nx, ny, pixelScaleArcsec } = params
  const fitsX = pngX - 0.5
  const fitsY = ny - 0.5 - pngY
  const crpix0X = nx / 2 - 0.5
  const crpix0Y = ny / 2 - 0.5
  const scaleRad = (Math.max(0.5, pixelScaleArcsec) / 3600) * DEG2RAD

  // cdelt1 is negative (East left), cdelt2 is positive (North up)
  const x = -(fitsX - crpix0X) * scaleRad
  const y = (fitsY - crpix0Y) * scaleRad
  const rho = Math.hypot(x, y)
  if (rho === 0) {
    return {
      raDeg: ((centerRaDeg % 360) + 360) % 360,
      decDeg: centerDecDeg,
    }
  }

  const c = Math.atan(rho)
  const cosC = Math.cos(c)
  const sinC = Math.sin(c)
  const dec0 = centerDecDeg * DEG2RAD
  const ra0 = centerRaDeg * DEG2RAD
  const cosDec0 = Math.cos(dec0)
  const sinDec0 = Math.sin(dec0)

  const sinDec = Math.max(-1, Math.min(1, cosC * sinDec0 + (y * sinC * cosDec0) / rho))
  const dec = Math.asin(sinDec)
  const ra = ra0 + Math.atan2(x * sinC, rho * cosDec0 * cosC - y * sinDec0 * sinC)

  return {
    raDeg: (((ra * RAD2DEG) % 360) + 360) % 360,
    decDeg: dec * RAD2DEG,
  }
}

export function worldToPixelTan(
  raDeg: number,
  decDeg: number,
  params: TanWcsParams,
): { x: number; y: number } | null {
  const { centerRaDeg, centerDecDeg, nx, ny, pixelScaleArcsec } = params
  const ra = raDeg * DEG2RAD
  const dec = decDeg * DEG2RAD
  const ra0 = centerRaDeg * DEG2RAD
  const dec0 = centerDecDeg * DEG2RAD

  const cosDec = Math.cos(dec)
  const sinDec = Math.sin(dec)
  const cosDec0 = Math.cos(dec0)
  const sinDec0 = Math.sin(dec0)
  const dRa = ra - ra0
  const cosDRa = Math.cos(dRa)

  const cosC = sinDec0 * sinDec + cosDec0 * cosDec * cosDRa
  if (cosC <= 1e-6) return null

  const x = (cosDec * Math.sin(dRa)) / cosC
  const y = (cosDec0 * sinDec - sinDec0 * cosDec * cosDRa) / cosC
  const scaleRad = (Math.max(0.5, pixelScaleArcsec) / 3600) * DEG2RAD

  const crpix0X = nx / 2 - 0.5
  const crpix0Y = ny / 2 - 0.5
  const fitsX = crpix0X - x / scaleRad
  const fitsY = crpix0Y + y / scaleRad

  return {
    x: Number((fitsX + 0.5).toFixed(2)),
    y: Number((ny - 0.5 - fitsY).toFixed(2)),
  }
}

export function sphericalSeparationArcsec(
  ra1Deg: number,
  dec1Deg: number,
  ra2Deg: number,
  dec2Deg: number,
): number {
  const r1 = ra1Deg * DEG2RAD
  const d1 = dec1Deg * DEG2RAD
  const r2 = ra2Deg * DEG2RAD
  const d2 = dec2Deg * DEG2RAD
  const sd = Math.sin((d2 - d1) / 2)
  const sr = Math.sin((r2 - r1) / 2)
  const a = sd * sd + Math.cos(d1) * Math.cos(d2) * sr * sr
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return c * RAD2DEG * 3600
}
