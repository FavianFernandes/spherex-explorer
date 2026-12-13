import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/mocks/server'
import SelectedObjectPanel from './SelectedObjectPanel'
import SPHERExSpectralGraph from './SPHERExSpectralGraph'
import DifferenceAnalysis from './DifferenceAnalysis'
import { SPHERExTimeLapseViewer } from './SPHERExTimeLapseViewer'
import type { SelectedObjectState } from './selectedObject'
import type { components } from '@/api/schema'

const plotlyMockState = vi.hoisted(() => ({
  react: vi.fn(),
}))

vi.mock('plotly.js-basic-dist-min', () => ({
  default: {
    react: plotlyMockState.react,
  },
}))

type ObservationFrame = components['schemas']['ObservationFrame']

function makeTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

describe('Scientific UI workflows', () => {
  beforeEach(() => {
    plotlyMockState.react.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('SelectedObjectPanel distinguishes Search Default vs selected object with ambiguous matches', () => {
    const onView = vi.fn()
    const onClear = vi.fn()
    const { rerender } = render(
      <SelectedObjectPanel
        selectedObject={null}
        searchRa={269.452075}
        searchDec={4.693364}
        onViewSpectrum={onView}
        onClearSelection={onClear}
      />,
    )
    expect(screen.getByText('Search Default')).toBeInTheDocument()
    expect(screen.getByText(/No source clicked yet/i)).toBeInTheDocument()

    const obj: SelectedObjectState = {
      objectId: 'GAIA-4472832130942575872',
      displayName: 'Gaia DR3 4472832130942575872',
      catalogueSource: 'gaia_dr3',
      raDeg: 269.461,
      decDeg: 4.701,
      raHms: '17:57:50.64',
      decDms: '+04:42:03.6',
      detector: 'D3',
      wavelengthUm: 2.1,
      obsDate: '2025-05-05T12:00:00Z',
      fluxMjySr: 4.25,
      fluxErrMjySr: 0.12,
      fluxUjy: 380.0,
      fluxErrUjy: 11.0,
      snr: 35.4,
      qualityFlag: 0,
      isUsable: true,
      gMag: 11.2,
      parallaxMas: 2.1,
      pmraMasYr: -5.4,
      pmdecMasYr: 12.1,
      catalogStatus: 'ambiguous',
      possibleMatches: [
        { source: 'Gaia DR3', identifier: '4472832130942575872', separationArcsec: 0.42 },
        { source: 'AllWISE', identifier: 'J175750.6+044203', separationArcsec: 1.35 },
      ],
    } as SelectedObjectState

    rerender(
      <SelectedObjectPanel
        selectedObject={obj}
        searchRa={269.452075}
        searchDec={4.693364}
        onViewSpectrum={onView}
        onClearSelection={onClear}
      />,
    )

    expect(screen.getByText(/Ambiguous match/i)).toBeInTheDocument()
    expect(screen.getByText(/Nearby catalogue matches/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /View Spectrum/i }))
    expect(onView).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Clear/i }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('SPHERExSpectralGraph uses distinct requests on selection change and preserves unmeasured gaps', async () => {
    const requestedBodies: Array<Record<string, unknown>> = []
    server.use(
      http.post('*/api/spectra/compare', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>
        requestedBodies.push(body)
        const raVal = Number(body.ra)
        const decVal = Number(body.dec)
        const includeRecon = Boolean(body.include_model_reconstruction)
        const mkChannels = (fluxBase: number) =>
          Array.from({ length: 102 }, (_, idx) => {
            const direct = idx < 11 && idx !== 4
            return {
              channel: idx + 1,
              detector: idx < 17 ? 'D1' : 'D2',
              wavelength_um: Number((0.75 + idx * 0.04).toFixed(3)),
              bandwidth_um: 0.03,
              flux: direct ? fluxBase + idx * 0.1 : null,
              flux_err: direct ? 0.05 : null,
              flux_ujy: direct ? (fluxBase + idx * 0.1) * 100 : null,
              flux_err_ujy: direct ? 5.0 : null,
              reconstructed_flux: !direct && includeRecon ? fluxBase : null,
              reconstructed_flux_ujy: !direct && includeRecon ? fluxBase * 100 : null,
              n_exposures: direct ? 2 : 0,
              directly_measured: direct,
              measured: direct,
              reconstructed: !direct && includeRecon,
            }
          })

        return HttpResponse.json({
          object_id: String(body.object_id || `OBJ-${raVal.toFixed(4)}`),
          ra_deg: raVal,
          dec_deg: decVal,
          source_category: 'IR Source',
          band_count: 102,
          data_origin: 'NASA IRSA SPHEREx Archive',
          flux_unit: body.flux_unit_mode === 'mjy_sr' ? 'MJy/sr' : 'µJy',
          insufficient_coverage: raVal > 269.5,
          insufficient_coverage_message:
            raVal > 269.5 ? 'Insufficient spectral coverage for this object.' : null,
          model_reconstruction_enabled: includeRecon,
          available_epochs: ['2025-05', '2025-11'],
          compared_epochs: ['2025-05', '2025-11'],
          epoch_spectra: [
            {
              epoch_id: '2025-05',
              observation_date: '2025-05-05',
              n_observations_used: 2,
              directly_measured_count: 10,
              reconstructed_count: includeRecon ? 5 : 0,
              flux_unit: 'MJy/sr',
              wavelength_coverage_um: [0.75, 1.11],
              data_origin: 'NASA IRSA SPHEREx Archive',
              raw_points: [],
              channels_102: mkChannels(raVal > 269.5 ? 9.0 : 2.0),
            },
            {
              epoch_id: '2025-11',
              observation_date: '2025-11-05',
              n_observations_used: 2,
              directly_measured_count: 10,
              reconstructed_count: includeRecon ? 5 : 0,
              flux_unit: 'MJy/sr',
              wavelength_coverage_um: [0.75, 1.11],
              data_origin: 'NASA IRSA SPHEREx Archive',
              raw_points: [],
              channels_102: mkChannels(raVal > 269.5 ? 9.5 : 2.4),
            },
          ],
          difference_spectrum_102: [],
          graph_urls: {},
        })
      }),
    )

    const client = makeTestQueryClient()
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SPHERExSpectralGraph
          ra={269.452075}
          dec={4.693364}
          targetName="Barnard's Star"
          isDefaultTarget
        />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(screen.getByText(/10 of 102 \(epoch\)/i)).toBeInTheDocument())
    expect(screen.getByText(/Original search default/i)).toBeInTheDocument()
    expect(plotlyMockState.react).toHaveBeenCalled()

    const firstPlotCall = plotlyMockState.react.mock.calls[0]
    const traces1 = firstPlotCall[1] as Array<{ connectgaps?: boolean; y?: Array<number | null> }>
    expect(traces1[0].connectgaps).toBe(false)
    expect(traces1[0].y?.filter((v) => v === null).length).toBe(92)

    expect(requestedBodies[0]).toMatchObject({ flux_unit_mode: 'mjy_sr', use_demo_fixture: false })
    const plots = plotlyMockState.react.mock.calls
    expect(plots).toHaveLength(3)
    for (const [, traces] of plots) {
      expect(traces[0].y[4]).toBeNull()
      expect(traces[0].error_y.visible).toBe(false)
      expect(traces[1].line.dash).toBe('dash')
      expect(traces[1].x).toEqual([0.87, 0.95, null])
    }
    expect(plots[1][1]).toHaveLength(4)
    expect(plots[2][1][0].y[0]).toBeCloseTo(0.4)
    fireEvent.click(screen.getByLabelText(/Dashed lines/i))
    expect(plots.at(-1)?.[1]).toHaveLength(1)
    fireEvent.click(screen.getByLabelText(/Error bars/i))
    expect(plots.at(-1)?.[1][0].error_y.visible).toBe(true)
    expect(requestedBodies).toHaveLength(1)

    // Switch to nearby distinct selected object
    rerender(
      <QueryClientProvider client={client}>
        <SPHERExSpectralGraph
          ra={269.6123}
          dec={4.7123}
          objectId="GAIA-999"
          targetName="Gaia DR3 999"
          isDefaultTarget={false}
        />
      </QueryClientProvider>,
    )

    await waitFor(() =>
      expect(screen.getByText(/Insufficient spectral coverage for this object/i)).toBeInTheDocument(),
    )
    expect(requestedBodies.length).toBe(2)
    expect(requestedBodies[1].ra).toBeCloseTo(269.6123, 4)
    expect(requestedBodies[1].object_id).toBe('GAIA-999')
    expect(screen.queryByText(/Barnard's Star/)).not.toBeInTheDocument()
  })

  it('DifferenceAnalysis renders zero-candidate explanation, noise threshold, legend, and spectral warning', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    server.use(
      http.post('*/api/images/difference', () =>
        HttpResponse.json({
          diff_key: 'diff-test-1',
          difference_png_url: '/static/diff.png',
          significance_png_url: '/static/sig.png',
          early_png_url: '/static/early.png',
          late_png_url: '/static/late.png',
          early_date: '2025-05-05T00:00:00Z',
          late_date: '2025-11-05T00:00:00Z',
          early_detector: 'D1',
          late_detector: 'D3',
          early_wavelength_um: 0.95,
          late_wavelength_um: 2.15,
          photometric_scale_factor: 1.0,
          wavelength_compatible: false,
          scientific_warning: 'Different detectors/wavelengths compared; difference may be spectral.',
          noise_rms_mjy_sr: 0.042,
          detection_threshold_sigma: 5.0,
          detection_threshold_mjy_sr: 0.21,
          zero_candidates_reason: 'No sources exceeded the current 5.0 sigma detection threshold (RMS = 0.042 MJy/sr).',
          residual_map_b64: null,
          shape_ny_nx: [100, 100],
          pixel_scale_arcsec: 6.15,
          orientation: { north: 'up', east: 'left', origin: 'top_left' },
          flux_unit: 'MJy/sr',
          display_scale: { vmin: -0.5, vmax: 0.5 },
          target_px: { x: 50, y: 50 },
          comparable_with: [],
          candidates: [],
        }),
      ),
    )

    const mkFrame = (obs_id: string, mjd: number): ObservationFrame => ({
      obs_id,
      detector: 'D1',
      mjd,
      date_iso: mjd < 60850 ? '2025-05-05T00:00:00Z' : '2025-11-05T00:00:00Z',
      em_min_um: 0.8,
      em_max_um: 1.1,
      release: 'DR1',
      survey_week: null,
      survey_pass: null,
      pixel_scale_arcsec: 6.15,
      flux_unit: 'MJy/sr',
      full_fits_url: `https://example.com/${obs_id}.fits`,
      cutout_fits_url: `https://example.com/${obs_id}-cutout.fits`,
      preview_png_url: `/static/${obs_id}.png`,
      target_px: { x: 50, y: 50 },
      comparable_with: [],
    })

    const client = makeTestQueryClient()
    render(
      <QueryClientProvider client={client}>
        <DifferenceAnalysis
          ra={269.452}
          dec={4.693}
          fovArcmin={15}
          firstFrame={mkFrame('obs-early', 60800)}
          secondFrame={mkFrame('obs-late', 60980)}
        />
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Run Difference Imaging/i }))
    await waitFor(() =>
      expect(screen.getByText(/Zero potential detections above threshold/i)).toBeInTheDocument(),
    )
    expect(screen.getByText(/Spectral Mismatch Warning/i)).toBeInTheDocument()
    expect(screen.getByText(/Red \(\+\): Later brighter/i)).toBeInTheDocument()
    expect(screen.getByText(/Blue \(−\): Later fainter/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Expand Side-by-Side/i })).toBeInTheDocument()
  })

  it('SPHERExTimeLapseViewer handles manual marking progress, frame skipping, and Isolate Source payload', async () => {
    // Stub window.Image so async frame preloading resolves cleanly in jsdom
    vi.stubGlobal(
      'Image',
      class MockImage {
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_val: string) {
          queueMicrotask(() => this.onload?.())
        }
      },
    )

    const tlRequests: Array<Record<string, unknown>> = []
    server.use(
      http.post('*/api/images/timelapse', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>
        tlRequests.push(body)
        const iso = Boolean(body.isolate_moving_object)
        return HttpResponse.json({
          query_ra_deg: 269.452075,
          query_dec_deg: 4.693364,
          fov_arcmin: 15,
          detector: 'D3',
          available_detectors: ['D3'],
          alignment_mode: body.alignment_mode ?? 'fixed_sky',
          sampling_mode: 'epoch_best',
          isolate_moving_object: iso,
          isolation_radius_pix: body.isolation_radius_pix ?? 5,
          can_animate: true,
          total_frames: iso ? 1 : 2,
          total_sequence_frames: 2,
          excluded_unmarked_frames: iso ? 1 : 0,
          epochs_covered: ['2025-05', '2025-11'],
          ordered_dates: ['2025-05-05', '2025-11-05'],
          shape_ny_nx: [100, 100],
          pixel_scale_arcsec: 6.15,
          orientation: { north: 'up', east: 'left', origin: 'top_left' },
          flux_unit: 'MJy/sr',
          display_scale: { vmin: 0, vmax: 10, stretch: 'asinh', colormap: 'inferno' },
          initial_ra_deg: 269.452075,
          initial_dec_deg: 4.693364,
          final_ra_deg: 269.452075,
          final_dec_deg: 4.6939,
          angular_displacement_arcsec: 2.0,
          time_baseline_days: 180.0,
          estimated_motion_arcsec_per_yr: 4.06,
          motion_estimate_disclaimer: 'Estimated apparent motion from manual frame markings only.',
          frame_duration_ms: 600,
          gif_url: '/static/tl.gif',
          gif_download_url: '/static/tl.gif?download=1',
          download_filename: 'tl.gif',
          scientific_warning: null,
          frames: [
            {
              frame_index: 0,
              obs_id: 'obs-1',
              epoch_id: '2025-05',
              detector: 'D3',
              date_iso: '2025-05-05T00:00:00Z',
              mjd: 60800,
              wavelength_um: 2.1,
              bandwidth_um: 0.04,
              usable_pixel_fraction: 1.0,
              background_mjy_sr: 0.2,
              noise_std_mjy_sr: 0.02,
              object_ra_deg: 269.452075,
              object_dec_deg: 4.693364,
              flux_mjy_sr: 3.1,
              flux_ujy: 280.0,
              snr: 22.0,
              quality_flag: 0,
              flag_labels: ['NOMINAL'],
              target_px: { x: 50, y: 50 },
              cutout_fits_url: 'https://example.com/obs-1.fits',
              frame_png_url: '/static/obs-1.png',
              manually_marked: iso,
            },
            ...(iso
              ? []
              : [
                  {
                    frame_index: 1,
                    obs_id: 'obs-2',
                    epoch_id: '2025-11',
                    detector: 'D3',
                    date_iso: '2025-11-05T00:00:00Z',
                    mjd: 60980,
                    wavelength_um: 2.1,
                    bandwidth_um: 0.04,
                    usable_pixel_fraction: 1.0,
                    background_mjy_sr: 0.2,
                    noise_std_mjy_sr: 0.02,
                    object_ra_deg: 269.452075,
                    object_dec_deg: 4.693364,
                    flux_mjy_sr: 3.0,
                    flux_ujy: 270.0,
                    snr: 21.0,
                    quality_flag: 0,
                    flag_labels: ['NOMINAL'],
                    target_px: { x: 50, y: 50 },
                    cutout_fits_url: 'https://example.com/obs-2.fits',
                    frame_png_url: '/static/obs-2.png',
                  },
                ]),
          ],
        })
      }),
    )

    render(<SPHERExTimeLapseViewer ra={269.452075} dec={4.693364} targetName="Barnard's Star" />)

    await waitFor(() => expect(screen.getByText(/0 of 2 frames marked/i)).toBeInTheDocument())

    // Enable Mark Object and click frame center on obs-1
    fireEvent.click(screen.getByRole('button', { name: /Mark Object/i }))
    const img = screen.getByAltText(/SPHEREx obs-1/i)
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    fireEvent.click(img, { clientX: 55, clientY: 45 })

    await waitFor(() => expect(screen.getByText(/1 of 2 frames marked/i)).toBeInTheDocument())

    // Advance to obs-2 and skip it
    fireEvent.click(screen.getByRole('button', { name: /Next/i }))
    await waitFor(() => expect(screen.getByAltText(/SPHEREx obs-2/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Skip Frame/i }))

    await waitFor(() => expect(screen.getByText(/1 of 2 frames marked \(1 skipped\)/i)).toBeInTheDocument())

    expect(tlRequests).toHaveLength(1)
    expect(screen.getByAltText(/SPHEREx obs-2/i)).toBeInTheDocument()
    // Isolate Source submits manual_marks payload
    fireEvent.click(screen.getByRole('button', { name: /Isolate Source/i }))
    await waitFor(() => expect(tlRequests.some((r) => r.isolate_moving_object === true)).toBe(true))
    const isoReq = tlRequests.find((r) => r.isolate_moving_object === true)!
    expect(Array.isArray(isoReq.manual_marks)).toBe(true)
    expect((isoReq.manual_marks as Array<Record<string, unknown>>).length).toBe(2)

    vi.unstubAllGlobals()
  })
})
