from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

import astropy.units as u
import numpy as np
from astropy.coordinates import SkyCoord
from astropy.io import fits
from fastapi.testclient import TestClient
from PIL import Image

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import science_engine as sci  # noqa: E402
from app import spherex_connector as conn  # noqa: E402
from app.main import app  # noqa: E402


def _make_controlled_mef(
    date_obs: str,
    detector: str = "3",
    wavelength_um: float = 2.0,
    shape: tuple[int, int] = (96, 96),
    sources: list[tuple[float, float, float]] | None = None,
    noise_sigma: float = 0.015,
    seed: int = 42,
) -> dict:
    ny, nx = shape
    wcs, _ = conn.build_north_up_wcs(180.0, 20.0, fov_arcmin=(nx * 6.15) / 60.0, pixel_scale_arcsec=6.15)
    # Force exact matching grid shape
    w = wcs.deepcopy()
    w.wcs.crpix = [nx / 2.0 + 0.5, ny / 2.0 + 0.5]
    rng = np.random.default_rng(seed)
    img = 0.25 + rng.normal(0.0, noise_sigma, size=(ny, nx))
    yy, xx = np.indices((ny, nx))
    for sx, sy, peak in sources or []:
        img += peak * np.exp(-((xx - sx) ** 2 + (yy - sy) ** 2) / (2.0 * 1.15 ** 2))
    var = np.full((ny, nx), noise_sigma ** 2, dtype=np.float64)
    flags = np.zeros((ny, nx), dtype=np.int64)
    return {
        "fits_path": Path("memory_test.fits"),
        "image": img,
        "variance": var,
        "flags": flags,
        "wcs": w,
        "header": fits.Header({"DATE-OBS": date_obs, "DETECTOR": detector, "BUNIT": "MJy/sr"}),
        "shape": (ny, nx),
        "pixel_scale_arcsec": 6.15,
        "omega_pix_sr": (6.15 / 206264.806247) ** 2,
        "bunit": "MJy/sr",
        "is_synthetic": False,
        "data_origin": "Controlled Test FITS",
        "wavelength_fn": lambda x, y: (wavelength_um, 0.045),
        "center_wavelength_um": wavelength_um,
        "center_bandwidth_um": 0.045,
        "date_obs": date_obs,
        "detector": detector,
        "fov_coverage_fraction": 1.0,
        "coverage_complete": True,
        "coverage_warning": None,
        "target_px": {"x": nx / 2.0, "y": ny / 2.0},
    }


def test_browser_to_fits_xy_roundtrip():
    wcs, (ny, nx) = conn.build_north_up_wcs(269.452075, 4.693364, 15.0, 6.15)
    # Geometric center of canvas corresponds to FITS crpix - 1 = (72.5, 72.5)
    fx, fy = sci.browser_to_fits_xy(nx / 2.0, ny / 2.0, nx, ny, ny, nx)
    assert abs(fx - (nx / 2.0 - 0.5)) < 1e-6
    assert abs(fy - (ny / 2.0 - 0.5)) < 1e-6
    sky = wcs.pixel_to_world(fx, fy)
    assert abs(sky.ra.deg - 269.452075) < 1e-6
    assert abs(sky.dec.deg - 4.693364) < 1e-6

    px_x, px_y = wcs.world_to_pixel(SkyCoord(ra=269.452075 * u.deg, dec=4.693364 * u.deg, frame="icrs"))
    png_x, png_y = sci._fits_xy_to_png_xy(float(px_x), float(px_y), ny)
    assert abs(png_x - nx / 2.0) < 0.02
    assert abs(png_y - ny / 2.0) < 0.02


def test_difference_imaging_controlled_scenarios():
    coord = SkyCoord(ra=180.0 * u.deg, dec=20.0 * u.deg, frame="icrs")

    # 1. Unchanged source -> ~0 residual, 0 detections
    m_e1 = _make_controlled_mef("2025-05-01T00:00:00", sources=[(48.0, 48.0, 3.0)], seed=10)
    m_l1 = _make_controlled_mef("2025-11-01T00:00:00", sources=[(48.0, 48.0, 3.0)], seed=11)
    res_unchanged = sci.compute_difference_from_mefs(m_e1, m_l1, coord, fov_arcmin=(96 * 6.15) / 60.0)
    assert len(res_unchanged["candidates"]) == 0
    assert res_unchanged["zero_candidates_reason"] is not None
    assert "threshold" in res_unchanged["zero_candidates_reason"].lower()

    # 2. Brightening source -> positive red residual, unchanged source cancels cleanly
    m_e2 = _make_controlled_mef("2025-05-01T00:00:00", sources=[(48.0, 48.0, 1.0), (25.0, 25.0, 2.0)], seed=20)
    m_l2 = _make_controlled_mef("2025-11-01T00:00:00", sources=[(48.0, 48.0, 1.0), (25.0, 25.0, 5.5)], seed=21)
    res_bright = sci.compute_difference_from_mefs(m_e2, m_l2, coord, fov_arcmin=(96 * 6.15) / 60.0)
    assert len(res_bright["candidates"]) == 1
    assert res_bright["candidates"][0]["residual_type"] == "positive_later_brighter"
    assert res_bright["candidates"][0]["peak_residual_mjy_sr"] > 2.5

    # 3. Fading source -> negative blue residual, unchanged source cancels cleanly
    m_e3 = _make_controlled_mef("2025-05-01T00:00:00", sources=[(48.0, 48.0, 1.5), (68.0, 30.0, 5.0)], seed=30)
    m_l3 = _make_controlled_mef("2025-11-01T00:00:00", sources=[(48.0, 48.0, 1.5), (68.0, 30.0, 1.0)], seed=31)
    res_fade = sci.compute_difference_from_mefs(m_e3, m_l3, coord, fov_arcmin=(96 * 6.15) / 60.0)
    assert len(res_fade["candidates"]) == 1
    assert res_fade["candidates"][0]["residual_type"] == "negative_earlier_brighter"
    assert res_fade["candidates"][0]["peak_residual_mjy_sr"] < -2.5

    # 4. Shifted / moving source (3 pixels = ~18.45 arcsec) -> moving_dipole_pair
    m_e4 = _make_controlled_mef("2025-05-01T00:00:00", sources=[(30.0, 30.0, 3.0), (50.0, 50.0, 4.0)], seed=40)
    m_l4 = _make_controlled_mef("2025-11-01T00:00:00", sources=[(30.0, 30.0, 3.0), (53.0, 50.0, 4.0)], seed=41)
    res_shift = sci.compute_difference_from_mefs(m_e4, m_l4, coord, fov_arcmin=(96 * 6.15) / 60.0)
    dipoles = [c for c in res_shift["candidates"] if c["match"]["match_type"] == "moving_dipole_pair"]
    assert len(dipoles) >= 1
    assert 15.0 <= float(dipoles[0]["match"]["separation_arcsec"]) <= 22.0

    # Verify residual_map_b64 matches shape & numerical peak
    raw_bytes = base64.b64decode(res_shift["residual_map_b64"])
    arr = np.frombuffer(raw_bytes, dtype="<f4").reshape(res_shift["shape_ny_nx"])
    assert np.nanmax(arr) > 2.5
    assert np.nanmin(arr) < -2.5

    # 5. Spectral wavelength incompatibility warning
    m_e5 = _make_controlled_mef("2025-05-01T00:00:00", detector="3", wavelength_um=1.69, seed=50)
    m_l5 = _make_controlled_mef("2025-11-01T00:00:00", detector="3", wavelength_um=2.12, seed=51)
    res_warn = sci.compute_difference_from_mefs(m_e5, m_l5, coord, fov_arcmin=(96 * 6.15) / 60.0)
    assert res_warn["wavelength_compatible"] is False
    assert res_warn["scientific_warning"] is not None
    assert "spectral" in res_warn["scientific_warning"].lower()


def test_honest_102_channel_binning_preserves_gaps():
    raw_points = [
        {"obs_id": "o1", "wavelength_um": 1.00, "flux": 2.5, "flux_err": 0.1, "flux_ujy": 5000.0, "flux_err_ujy": 200.0, "is_usable": True},
        {"obs_id": "o2", "wavelength_um": 2.00, "flux": 4.0, "flux_err": 0.2, "flux_ujy": 8000.0, "flux_err_ujy": 400.0, "is_usable": True},
    ]
    ch_default = sci.bin_spectrum_to_102_channels(raw_points, include_model_reconstruction=False)
    measured = [c for c in ch_default if c["directly_measured"]]
    unmeasured = [c for c in ch_default if not c["directly_measured"]]
    assert len(measured) == 2
    assert len(unmeasured) == 100
    assert all(c["flux"] is None and c["flux_ujy"] is None and not c["measured"] for c in unmeasured)

    # Same input should NOT invent fake difference between epochs
    diff = sci.compute_102_difference_spectrum(ch_default, ch_default)
    comp = [d for d in diff if d["comparable"]]
    assert len(comp) == 2
    assert all(d["delta_flux"] == 0.0 and d["delta_flux_ujy"] == 0.0 for d in comp)

    # Optional model reconstruction stays cleanly separated from directly_measured
    ch_recon = sci.bin_spectrum_to_102_channels(raw_points, include_model_reconstruction=True)
    recon_only = [c for c in ch_recon if c["reconstructed"]]
    assert len(recon_only) > 0
    assert all(not c["directly_measured"] and not c["measured"] and c["flux"] is None and c["reconstructed_flux"] is not None for c in recon_only)


def test_nearby_sources_return_distinct_spectra_and_true_black_isolation():
    with TestClient(app, raise_server_exceptions=True) as client:
        # 1. Barnard's Star vs nearby clicked position (~2 arcmin away) must NOT reuse Barnard's Star's cached fixture
        r_b = client.post("/api/spectra/compare", json={"ra": 269.4485025, "dec": 4.7394201, "pmra_mas_yr": -801.551, "pmdec_mas_yr": 10362.394, "ref_epoch": 2016.0})
        assert r_b.status_code == 200
        d_b = r_b.json()

        r_near = client.post("/api/spectra/compare", json={"ra": 269.452075, "dec": 4.693364})
        assert r_near.status_code == 200
        d_near = r_near.json()

        assert d_b["directly_measured_channels_total"] < 102
        assert d_near["directly_measured_channels_total"] < 102
        # Compare raw points / directly measured fluxes: moving Barnard's Star at Gaia pos is much brighter than blank J2000 center
        b_fluxes = [c["flux_ujy"] for ep in d_b["epoch_spectra"] for c in ep["channels_102"] if c["directly_measured"] and c["flux_ujy"] is not None]
        n_fluxes = [c["flux_ujy"] for ep in d_near["epoch_spectra"] for c in ep["channels_102"] if c["directly_measured"] and c["flux_ujy"] is not None]
        assert len(b_fluxes) > 0 and len(n_fluxes) > 0
        assert max(b_fluxes) > 5.0 * max(abs(x) for x in n_fluxes)

        # 2. Click a non-preset position in WISE 0855 field -> verify identify + spectrum
        s_w = client.post("/api/search", json={"ra": "08h55m10.831s", "dec": "-07d14m42.53s", "fov_arcmin": 15.0}).json()
        first_obs = s_w["epochs"][0]["observations"][0]
        ident = client.post("/api/objects/identify", json={
            "cutout_fits_url": first_obs["cutout_fits_url"],
            "click_x": 45.0,
            "click_y": 50.0,
            "rendered_width": 146.0,
            "rendered_height": 146.0,
            "center_ra": s_w["query_ra_deg"],
            "center_dec": s_w["query_dec_deg"],
            "fov_arcmin": 15.0,
        }).json()
        assert ident["object_id"] != "SPX-133.79513-7.24515"

        # 3. Manual object marking & strict #000000 black background isolation in frames + GIF
        tl_orig = client.post("/api/images/timelapse", json={
            "ra": 269.452075,
            "dec": 4.693364,
            "fov_arcmin": 15.0,
            "detector": "D3",
            "alignment_mode": "fixed_sky",
            "sampling_mode": "epoch_best",
            "isolate_moving_object": False,
        }).json()
        assert len(tl_orig["frames"]) >= 2
        f0, f_last = tl_orig["frames"][0], tl_orig["frames"][-1]
        manual_marks = [
            {"obs_id": f0["obs_id"], "ra_deg": 269.4484, "dec_deg": 4.7650, "skipped": False},
            {"obs_id": f_last["obs_id"], "ra_deg": 269.4483, "dec_deg": 4.7668, "skipped": False},
        ]
        tl_iso = client.post("/api/images/timelapse", json={
            "ra": 269.452075,
            "dec": 4.693364,
            "fov_arcmin": 15.0,
            "detector": "D3",
            "alignment_mode": "fixed_sky",
            "sampling_mode": "epoch_best",
            "isolate_moving_object": True,
            "isolation_radius_pix": 5.0,
            "playback_speed": 2.0,
            "manual_marks": manual_marks,
        }).json()
        assert tl_iso["total_frames"] == 2
        assert tl_iso["excluded_unmarked_frames"] == len(tl_orig["frames"]) - 2
        assert tl_iso["frame_duration_ms"] == 325
        assert 5.0 <= tl_iso["angular_displacement_arcsec"] <= 8.0

        # Verify pure black (#000000) corners on both PNG frame and exported GIF frames
        png_name = Path(tl_iso["frames"][0]["frame_png_url"]).name
        with Image.open(conn.CACHE_DIR / png_name) as im:
            rgb = im.convert("RGB")
            assert rgb.getpixel((0, 0)) == (0, 0, 0)
            assert rgb.getpixel((rgb.width - 1, rgb.height - 1)) == (0, 0, 0)

        gif_name = Path(tl_iso["gif_url"]).name
        with Image.open(conn.CACHE_DIR / gif_name) as gif:
            assert getattr(gif, "n_frames", 1) == 2
            gif.seek(0)
            g0 = gif.convert("RGB")
            assert g0.getpixel((0, 0)) == (0, 0, 0)
            assert g0.getpixel((g0.width - 1, g0.height - 1)) == (0, 0, 0)
            # GIF format quantizes frame delay to 10ms ticks (325ms -> 320ms)
            assert abs(int(gif.info.get("duration", 0)) - 325) <= 10


def test_position_spectra_use_selected_pixels_and_exclude_fallback(monkeypatch, tmp_path):
    """Two picks in one non-preset field must use different apertures, even offline."""
    monkeypatch.setattr(conn, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(conn, "FIXTURES_DIR", tmp_path)
    frames = {}
    observations = []
    for i, (mjd, date) in enumerate([(60800, "2025-05-05"), (60980, "2025-11-01")]):
        key = f"obs-{i}"
        frames[key] = _make_controlled_mef(
            date, sources=[(27, 31, 1.0 + i), (65, 66, 6.0 - i)], seed=50 + i
        )
        observations.append(dict(obs_id=key, cutout_fits_url=key, detector="3", date_iso=date, mjd=mjd))
    monkeypatch.setattr(conn, "search_spherex_observations", lambda *a, **kw: observations)
    monkeypatch.setattr(conn, "read_spherex_mef", lambda url, **kw: frames[url])
    with TestClient(app) as client:
        def spectrum(x, y):
            coord = frames["obs-0"]["wcs"].pixel_to_world(x, y)
            result = client.post("/api/spectra/compare", json={"ra": coord.ra.deg, "dec": coord.dec.deg})
            assert result.status_code == 200, result.text
            return result.json()

        first = spectrum(27, 31)
        second = spectrum(65, 66)
        assert first["spectrum_png_url"] != second["spectrum_png_url"]
        assert first["epoch_spectra"][0]["raw_points"][0]["flux"] < second["epoch_spectra"][0]["raw_points"][0]["flux"]
        for result, sign in [(first, 1), (second, -1)]:
            pairs = [c for c in result["difference_spectrum_102"] if c["comparable"]]
            assert len(pairs) == 1 and pairs[0]["delta_flux"] * sign > 0
        frames["obs-1"]["is_synthetic"] = True
        partial = spectrum(27, 31)
        assert partial["epoch_spectra"][1]["directly_measured_count"] == 0
        assert not any(c["comparable"] for c in partial["difference_spectrum_102"])
        frames["obs-0"]["is_synthetic"] = True
        assert spectrum(27, 31)["insufficient_coverage"]
