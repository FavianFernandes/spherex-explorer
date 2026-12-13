"""
NASA SPHEREx Explorer — Scientific Analysis & Image Processing Engine (v2.4.0 Final)
"""

from __future__ import annotations

import os
from pathlib import Path

_base = Path(__file__).resolve().parent.parent
(_base / ".astropy" / "config").mkdir(parents=True, exist_ok=True)
(_base / ".astropy" / "cache").mkdir(parents=True, exist_ok=True)
(_base / ".matplotlib").mkdir(parents=True, exist_ok=True)

os.environ["ASTROPY_CONFIG_DIR"] = str(_base / ".astropy" / "config")
os.environ["ASTROPY_CACHE_DIR"] = str(_base / ".astropy" / "cache")
os.environ["MPLCONFIGDIR"] = str(_base / ".matplotlib")

import base64
import concurrent.futures
import hashlib
import json
import re
from pathlib import Path
from typing import Any

import astropy.units as u
import matplotlib
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
import numpy as np
from astropy.coordinates import SkyCoord
from astropy.stats import sigma_clipped_stats
from astropy.time import Time
from astropy.visualization import AsinhStretch, ImageNormalize
from astropy.wcs import WCS
from photutils.centroids import centroid_com
from photutils.detection import DAOStarFinder
from PIL import Image, ImageDraw
from reproject import reproject_interp
from scipy.ndimage import binary_erosion, gaussian_filter

from app import spherex_connector as conn

matplotlib.use("Agg")

# Official 6-Detector SPHEREx LVF 102-Channel Wavelength Grid (17 channels per detector, 0.75 to 5.00 um)
SPHEREX_102_GRID_UM: np.ndarray = np.concatenate([
    np.geomspace(0.75, 1.11, 17, endpoint=False),
    np.geomspace(1.11, 1.64, 17, endpoint=False),
    np.geomspace(1.64, 2.42, 17, endpoint=False),
    np.geomspace(2.42, 3.82, 17, endpoint=False),
    np.geomspace(3.82, 4.42, 17, endpoint=False),
    np.geomspace(4.42, 5.00, 17, endpoint=True),
])


def browser_to_fits_xy(
    click_x: float,
    click_y: float,
    rendered_width: float,
    rendered_height: float,
    ny: int,
    nx: int,
) -> tuple[float, float]:
    rw = max(1.0, float(rendered_width))
    rh = max(1.0, float(rendered_height))
    # Canvas/PNG pixel centers sit at (k + 0.5); pixel [0..nx) in FITS has 0-based index k in [0..nx-1].
    png_x = float(np.clip(click_x / rw * nx, 0.0, float(nx)))
    png_y = float(np.clip(click_y / rh * ny, 0.0, float(ny)))
    fits_x = float(np.clip(png_x - 0.5, 0.0, float(nx - 1)))
    fits_y = float(np.clip(float(ny) - 0.5 - png_y, 0.0, float(ny - 1)))
    return fits_x, fits_y


def _fits_xy_to_png_xy(fits_x: float, fits_y: float, ny: int) -> tuple[float, float]:
    return round(float(fits_x) + 0.5, 2), round(float(ny) - 0.5 - float(fits_y), 2)


def _propagate_skycoord_to_obs(
    coord: SkyCoord,
    obs_date_iso: str | None,
    pmra_mas_yr: float | None = None,
    pmdec_mas_yr: float | None = None,
    ref_epoch: float | None = None,
) -> SkyCoord:
    if pmra_mas_yr is None and pmdec_mas_yr is None:
        return coord
    if not np.isfinite(pmra_mas_yr or 0.0) and not np.isfinite(pmdec_mas_yr or 0.0):
        return coord
    t_obs = conn._parse_obs_time(obs_date_iso)
    ref_ep = float(ref_epoch) if ref_epoch is not None and np.isfinite(ref_epoch) else 2016.0
    dt_yr = float(t_obs.jyear - ref_ep)
    ra0 = float(coord.ra.deg)
    dec0 = float(coord.dec.deg)
    cos_dec = max(0.05, float(np.cos(np.deg2rad(dec0))))
    dra = (float(pmra_mas_yr or 0.0) / 3600000.0 / cos_dec) * dt_yr
    ddec = (float(pmdec_mas_yr or 0.0) / 3600000.0) * dt_yr
    return SkyCoord(ra=((ra0 + dra) % 360.0) * u.deg, dec=np.clip(dec0 + ddec, -90.0, 90.0) * u.deg, frame="icrs")


def extract_source_at_radec(
    cutout_fits_url: str,
    target_coord: SkyCoord,
    refine_centroid: bool = True,
    box_size: int = 3,
    fov_arcmin: float = 15.0,
    max_centroid_shift_px: float = 1.8,
    aperture_radius_pix: float = 2.5,
    allow_out_of_footprint: bool = False,
) -> dict[str, Any]:
    mef = conn.read_spherex_mef(cutout_fits_url, target_coord=target_coord, fov_arcmin=fov_arcmin)
    img = mef["image"].copy()
    var = mef["variance"].copy()
    flags = mef["flags"]
    wcs = mef["wcs"]
    ny, nx = mef["shape"]

    bad_mask = (~np.isfinite(img)) | (~np.isfinite(var)) | ((flags & conn.UNUSABLE_BITMASK) != 0)
    img[bad_mask] = np.nan
    var[bad_mask] = np.nan

    tx, ty = wcs.world_to_pixel(target_coord)
    x0, y0 = float(tx), float(ty)
    in_footprint = bool(np.isfinite(x0) and np.isfinite(y0) and (0.0 <= x0 < float(nx)) and (0.0 <= y0 < float(ny)))

    if not in_footprint:
        if not allow_out_of_footprint:
            raise ValueError(
                f"Target ({target_coord.ra.deg:.5f}, {target_coord.dec.deg:+.5f}) falls outside the cutout WCS footprint."
            )
        lam_c, bw_c = mef["center_wavelength_um"], mef["center_bandwidth_um"]
        px_c, py_c = _fits_xy_to_png_xy(np.clip(x0 if np.isfinite(x0) else 0.0, 0.0, nx - 1.0), np.clip(y0 if np.isfinite(y0) else 0.0, 0.0, ny - 1.0), ny)
        return {
            "object_id": f"SPX-{target_coord.ra.deg:.5f}{target_coord.dec.deg:+.5f}",
            "ra_deg": round(float(target_coord.ra.deg), 6),
            "dec_deg": round(float(target_coord.dec.deg), 6),
            "ra_hms": target_coord.ra.to_string(unit=u.hourangle, sep=":", precision=3, pad=True),
            "dec_dms": target_coord.dec.to_string(unit=u.deg, sep=":", precision=2, alwayssign=True, pad=True),
            "fits_x": round(x0, 3) if np.isfinite(x0) else 0.0,
            "fits_y": round(y0, 3) if np.isfinite(y0) else 0.0,
            "png_x": px_c,
            "png_y": py_c,
            "target_px": {"x": px_c, "y": py_c},
            "flux_mjy_sr": 0.0,
            "flux_err_mjy_sr": 0.0,
            "flux_ujy": 0.0,
            "flux_err_ujy": 0.0,
            "background_mjy_sr": 0.0,
            "snr": 0.0,
            "position_err_arcsec": 9.9,
            "quality_flag": 1 << 9,
            "flag_labels": ["MISSING_DATA", "OUT_OF_FOOTPRINT"],
            "is_usable": False,
            "out_of_footprint": True,
            "partial_saturation": False,
            "n_aperture_pixels": 0,
            "wavelength_um": float(lam_c),
            "bandwidth_um": float(bw_c),
            "date_obs": mef["date_obs"],
            "detector": conn.normalize_detector_id(mef["detector"]),
            "data_origin": mef["data_origin"],
            "is_synthetic": mef["is_synthetic"],
        }

    yy, xx = np.indices((ny, nx))
    r_init = np.hypot(xx - x0, yy - y0)
    ann_mask = (r_init >= 4.0) & (r_init <= 8.0) & np.isfinite(img)
    if np.count_nonzero(ann_mask) >= 10:
        bg_med, bg_std = _safe_bg_stats(img[ann_mask], sigma=2.5, maxiters=5)
        n_ann = int(np.count_nonzero(ann_mask))
    else:
        valid_pixels = img[np.isfinite(img)]
        bg_med, bg_std = _safe_bg_stats(valid_pixels, sigma=3.0, maxiters=5)
        n_ann = max(1, int(valid_pixels.size))
    bg_std = max(float(bg_std), 1e-4)

    if refine_centroid:
        half = max(1, box_size // 2)
        ix = int(np.clip(round(x0), half, max(half, nx - half - 1)))
        iy = int(np.clip(round(y0), half, max(half, ny - half - 1)))
        sub_img = img[iy - half : iy + half + 1, ix - half : ix + half + 1] - float(bg_med)
        if sub_img.size > 0 and np.any(np.isfinite(sub_img)):
            peak_snr = float(np.nanmax(sub_img) / bg_std)
            if peak_snr >= 3.0:
                clean_sub = np.where(np.isfinite(sub_img) & (sub_img > 2.0 * bg_std), sub_img, 0.0)
                if np.sum(clean_sub) > 0:
                    cx_local, cy_local = centroid_com(clean_sub)
                    if np.isfinite(cx_local) and np.isfinite(cy_local):
                        cand_x = float((ix - half) + cx_local)
                        cand_y = float((iy - half) + cy_local)
                        # Bounded refinement: never jump to a neighbouring brighter source
                        if np.hypot(cand_x - x0, cand_y - y0) <= max_centroid_shift_px:
                            x0 = float(np.clip(cand_x, 0.0, nx - 1.0))
                            y0 = float(np.clip(cand_y, 0.0, ny - 1.0))

    r_final = np.hypot(xx - x0, yy - y0)
    ann_final = (r_final >= 4.0) & (r_final <= 8.0) & np.isfinite(img)
    if np.count_nonzero(ann_final) >= 10:
        bg_med, bg_std = _safe_bg_stats(img[ann_final], sigma=2.5, maxiters=5)
        n_ann = int(np.count_nonzero(ann_final))

    ap_mask = (r_final <= float(aperture_radius_pix))
    usable_ap = ap_mask & np.isfinite(img) & np.isfinite(var) & ((flags & conn.UNUSABLE_BITMASK) == 0)
    n_ap = int(np.count_nonzero(usable_ap))
    ap_flags_arr = flags[ap_mask]
    core_flags_arr = flags[r_final <= 1.25]
    sat_mask_bits = (1 << 1) | (1 << 2)
    partial_saturation = bool(np.any((core_flags_arr & sat_mask_bits) != 0)) if core_flags_arr.size else False

    omega_pix_sr = float(mef.get("omega_pix_sr") or ((mef["pixel_scale_arcsec"] / 206264.806247) ** 2))
    if n_ap > 0:
        vals = img[usable_ap] - float(bg_med)
        v_vals = np.maximum(1e-8, var[usable_ap])
        # Surface brightness in MJy/sr (mean over usable aperture) and integrated flux density in uJy
        flux_mjy_sr = float(np.mean(vals))
        flux_err_mjy_sr = float(np.sqrt(np.sum(v_vals) / (n_ap ** 2) + (bg_std ** 2) / max(1, n_ann)))
        flux_ujy = float(np.sum(vals) * omega_pix_sr * 1e12)
        flux_err_ujy = float(np.sqrt(np.sum(v_vals) + (n_ap ** 2) * (bg_std ** 2) / max(1, n_ann)) * omega_pix_sr * 1e12)
        snr = float(flux_ujy / flux_err_ujy) if flux_err_ujy > 0 else 0.0
        usable_meas = True
    else:
        flux_mjy_sr = 0.0
        flux_err_mjy_sr = float(bg_std)
        flux_ujy = 0.0
        flux_err_ujy = float(bg_std * omega_pix_sr * 1e12)
        snr = 0.0
        usable_meas = False

    combined_flag = int(np.bitwise_or.reduce(ap_flags_arr.ravel())) if ap_flags_arr.size else 0
    flag_labels = conn.decode_bitmask(combined_flag)
    if partial_saturation and "CORE_SATURATED_WING_PHOTOMETRY" not in flag_labels:
        flag_labels.append("CORE_SATURATED_WING_PHOTOMETRY")
    # Usable if at least 1 unflagged finite aperture pixel yielded a real measurement (even if core had overflow and wings were measured)
    is_usable = bool(usable_meas and (n_ap >= 1))

    sky_refined = wcs.pixel_to_world(x0, y0)
    ra_deg = float(sky_refined.ra.deg)
    dec_deg = float(sky_refined.dec.deg)
    lam_um, bw_um = mef["wavelength_fn"](x0, y0)

    png_x, png_y = _fits_xy_to_png_xy(x0, y0, ny)
    pos_err_arcsec = round(float(mef["pixel_scale_arcsec"] / max(2.0, min(50.0, abs(snr)))), 3)
    obj_id = f"SPX-{ra_deg:.5f}{dec_deg:+.5f}"

    return {
        "object_id": obj_id,
        "ra_deg": round(ra_deg, 6),
        "dec_deg": round(dec_deg, 6),
        "ra_hms": sky_refined.ra.to_string(unit=u.hourangle, sep=":", precision=3, pad=True),
        "dec_dms": sky_refined.dec.to_string(unit=u.deg, sep=":", precision=2, alwayssign=True, pad=True),
        "fits_x": round(x0, 3),
        "fits_y": round(y0, 3),
        "png_x": png_x,
        "png_y": png_y,
        "target_px": {"x": png_x, "y": png_y},
        "flux_mjy_sr": round(flux_mjy_sr, 5),
        "flux_err_mjy_sr": round(flux_err_mjy_sr, 5),
        "flux_ujy": round(flux_ujy, 3),
        "flux_err_ujy": round(flux_err_ujy, 3),
        "background_mjy_sr": round(float(bg_med), 5),
        "snr": round(snr, 2),
        "position_err_arcsec": pos_err_arcsec,
        "quality_flag": combined_flag,
        "flag_labels": flag_labels,
        "is_usable": is_usable,
        "out_of_footprint": False,
        "partial_saturation": partial_saturation,
        "n_aperture_pixels": n_ap,
        "wavelength_um": round(float(lam_um), 4),
        "bandwidth_um": round(float(bw_um), 4),
        "date_obs": mef["date_obs"],
        "detector": conn.normalize_detector_id(mef["detector"]),
        "data_origin": mef["data_origin"],
        "is_synthetic": mef["is_synthetic"],
    }


def identify_object_from_click(
    cutout_fits_url: str,
    click_x: float,
    click_y: float,
    rendered_width: float,
    rendered_height: float,
    center_ra: float | str | None = None,
    center_dec: float | str | None = None,
    fov_arcmin: float = 15.0,
    refine_centroid: bool = True,
    target_ra_deg: float | None = None,
    target_dec_deg: float | None = None,
) -> dict[str, Any]:
    mef = conn.read_spherex_mef(cutout_fits_url, fov_arcmin=fov_arcmin)
    center_coord = None
    if center_ra is not None and center_dec is not None:
        try:
            center_coord = conn.parse_coordinates(center_ra, center_dec)
        except Exception:
            center_coord = None
    if center_coord is None:
        m = re.search(r"center=([0-9.+-]+),([0-9.+-]+)d", cutout_fits_url)
        if m:
            try:
                center_coord = SkyCoord(ra=float(m.group(1)) * u.deg, dec=float(m.group(2)) * u.deg, frame="icrs")
            except Exception:
                center_coord = None

    has_explicit_sky = target_ra_deg is not None and target_dec_deg is not None
    if center_coord is not None:
        canon_wcs, canon_shape = conn.build_north_up_wcs(
            center_coord.ra.deg, center_coord.dec.deg, fov_arcmin, mef["pixel_scale_arcsec"]
        )
        ny, nx = canon_shape
        if has_explicit_sky:
            click_sky = SkyCoord(ra=float(target_ra_deg) * u.deg, dec=float(target_dec_deg) * u.deg, frame="icrs")
        else:
            fx, fy = browser_to_fits_xy(click_x, click_y, rendered_width, rendered_height, ny, nx)
            click_sky = canon_wcs.pixel_to_world(fx, fy)
        meas = extract_source_at_radec(
            cutout_fits_url,
            click_sky,
            refine_centroid=refine_centroid and not has_explicit_sky,
            fov_arcmin=fov_arcmin,
            allow_out_of_footprint=True,
        )
        ref_coord = SkyCoord(ra=meas["ra_deg"] * u.deg, dec=meas["dec_deg"] * u.deg, frame="icrs")
        cx, cy = canon_wcs.world_to_pixel(ref_coord)
        png_x, png_y = _fits_xy_to_png_xy(float(cx), float(cy), ny)
        meas["png_x"] = png_x
        meas["png_y"] = png_y
        meas["target_px"] = {"x": png_x, "y": png_y}
    else:
        ny, nx = mef["shape"]
        if has_explicit_sky:
            click_sky = SkyCoord(ra=float(target_ra_deg) * u.deg, dec=float(target_dec_deg) * u.deg, frame="icrs")
        else:
            fx, fy = browser_to_fits_xy(click_x, click_y, rendered_width, rendered_height, ny, nx)
            click_sky = mef["wcs"].pixel_to_world(fx, fy)
        meas = extract_source_at_radec(
            cutout_fits_url,
            click_sky,
            refine_centroid=refine_centroid and not has_explicit_sky,
            fov_arcmin=fov_arcmin,
            allow_out_of_footprint=True,
        )
        ref_coord = SkyCoord(ra=meas["ra_deg"] * u.deg, dec=meas["dec_deg"] * u.deg, frame="icrs")

    gaia_xm = conn.crossmatch_coord_with_gaia_dr3(ref_coord, obs_date_iso=meas["date_obs"], match_radius_arcsec=8.0)
    wise_xm = conn.crossmatch_coord_with_wise(ref_coord, radius_arcsec=12.0)
    simbad_xm = conn.query_simbad_crossmatch(ref_coord, radius_arcsec=12.0)

    possible_matches: list[dict[str, Any]] = []
    if simbad_xm.get("matches"):
        for sm in simbad_xm["matches"]:
            possible_matches.append({
                "source": "SIMBAD",
                "identifier": sm["main_id"],
                "object_type": sm.get("object_type"),
                "separation_arcsec": sm.get("separation_arcsec"),
            })
    if gaia_xm.get("possible_matches"):
        for gm in gaia_xm["possible_matches"]:
            possible_matches.append({
                "source": "Gaia DR3",
                "identifier": f"Gaia DR3 {gm['source_id']}",
                "object_type": None,
                "separation_arcsec": gm.get("separation_arcsec"),
            })
    for wm in wise_xm:
        possible_matches.append({
            "source": "AllWISE",
            "identifier": wm["designation"],
            "object_type": None,
            "separation_arcsec": wm.get("separation_arcsec"),
        })
    possible_matches.sort(key=lambda item: float(item["separation_arcsec"] if item.get("separation_arcsec") is not None else 999.0))

    has_match = bool(gaia_xm.get("matched") or wise_xm or simbad_xm.get("matched"))
    is_ambiguous = bool(gaia_xm.get("ambiguous") or simbad_xm.get("ambiguous"))
    catalog_status = "ambiguous" if is_ambiguous else ("matched" if has_match else "no_catalog_match")

    meas["gaia_crossmatch"] = gaia_xm
    meas["wise_matches"] = wise_xm
    meas["simbad_crossmatch"] = simbad_xm
    meas["catalog_status"] = catalog_status
    meas["possible_matches"] = possible_matches[:8]
    return meas


def bin_spectrum_to_102_channels(
    raw_points: list[dict[str, Any]],
    include_model_reconstruction: bool = False,
) -> list[dict[str, Any]]:
    edges = np.sqrt(SPHEREX_102_GRID_UM[:-1] * SPHEREX_102_GRID_UM[1:])
    bin_edges = np.concatenate([[0.70], edges, [5.15]])

    usable_pts = [
        p for p in raw_points
        if p.get("is_usable", True)
        and not p.get("out_of_footprint", False)
        and np.isfinite(p.get("flux", np.nan))
        and np.isfinite(p.get("flux_ujy", np.nan))
    ]

    channels: list[dict[str, Any]] = []
    for idx in range(102):
        lam_c = float(SPHEREX_102_GRID_UM[idx])
        lo, hi = float(bin_edges[idx]), float(bin_edges[idx + 1])
        bw = round(hi - lo, 4)
        det_idx = min(6, (idx // 17) + 1)

        if idx == 101:
            pts = [p for p in usable_pts if lo <= float(p["wavelength_um"]) <= hi]
        else:
            pts = [p for p in usable_pts if lo <= float(p["wavelength_um"]) < hi]

        if pts:
            flux_vals = np.array([float(p["flux"]) for p in pts], dtype=np.float64)
            err_vals = np.array([max(1e-6, float(p.get("flux_err") or 0.05)) for p in pts], dtype=np.float64)
            ujy_vals = np.array([float(p["flux_ujy"]) for p in pts], dtype=np.float64)
            uerr_vals = np.array([max(1e-3, float(p.get("flux_err_ujy") or 10.0)) for p in pts], dtype=np.float64)

            weights = 1.0 / (err_vals ** 2)
            w_sum = float(np.sum(weights))
            f_val = float(np.sum(flux_vals * weights) / w_sum) if w_sum > 0 else float(np.mean(flux_vals))
            f_err = float(1.0 / np.sqrt(w_sum)) if w_sum > 0 else float(np.mean(err_vals))

            uw = 1.0 / (uerr_vals ** 2)
            uw_sum = float(np.sum(uw))
            u_val = float(np.sum(ujy_vals * uw) / uw_sum) if uw_sum > 0 else float(np.mean(ujy_vals))
            u_err = float(1.0 / np.sqrt(uw_sum)) if uw_sum > 0 else float(np.mean(uerr_vals))

            channels.append({
                "channel": idx + 1,
                "detector": f"D{det_idx}",
                "wavelength_um": round(lam_c, 4),
                "bandwidth_um": bw,
                "flux": round(f_val, 5),
                "flux_err": round(f_err, 5),
                "flux_ujy": round(u_val, 3),
                "flux_err_ujy": round(u_err, 3),
                "reconstructed_flux": None,
                "reconstructed_flux_ujy": None,
                "n_exposures": len(pts),
                "directly_measured": True,
                "measured": True,
                "reconstructed": False,
            })
        else:
            channels.append({
                "channel": idx + 1,
                "detector": f"D{det_idx}",
                "wavelength_um": round(lam_c, 4),
                "bandwidth_um": bw,
                "flux": None,
                "flux_err": None,
                "flux_ujy": None,
                "flux_err_ujy": None,
                "reconstructed_flux": None,
                "reconstructed_flux_ujy": None,
                "n_exposures": 0,
                "directly_measured": False,
                "measured": False,
                "reconstructed": False,
            })

    if include_model_reconstruction:
        measured_indices = [i for i, ch in enumerate(channels) if ch["directly_measured"] and ch["flux"] is not None]
        if len(measured_indices) >= 2:
            m_lams = np.array([channels[i]["wavelength_um"] for i in measured_indices], dtype=np.float64)
            m_flux = np.array([float(channels[i]["flux"]) for i in measured_indices], dtype=np.float64)
            m_ujy = np.array([float(channels[i]["flux_ujy"]) for i in measured_indices], dtype=np.float64)
            min_lam, max_lam = float(m_lams[0]), float(m_lams[-1])
            for ch in channels:
                if ch["directly_measured"]:
                    continue
                lam = float(ch["wavelength_um"])
                if min_lam <= lam <= max_lam:
                    ch["reconstructed_flux"] = round(float(np.interp(lam, m_lams, m_flux)), 5)
                    ch["reconstructed_flux_ujy"] = round(float(np.interp(lam, m_lams, m_ujy)), 3)
                    ch["reconstructed"] = True

    return channels


def _build_cached_obs_url_map() -> dict[tuple[str, str], str]:
    mapping: dict[tuple[str, str], str] = {}
    for jf in list(conn.CACHE_DIR.glob("irsa_search_*.json")) + list(conn.FIXTURES_DIR.glob("search_*.json")):
        try:
            raw = json.loads(jf.read_text(encoding="utf-8"))
        except Exception:
            continue
        obs_items = raw if isinstance(raw, list) else [ob for ep in raw.get("epochs", []) for ob in ep.get("observations", [])]
        for ob in obs_items:
            url = ob.get("cutout_fits_url")
            if not url:
                continue
            key = (str(ob.get("obs_id", "")), conn.normalize_detector_id(ob.get("detector", "1")))
            if key in mapping:
                continue
            h = hashlib.sha256(url.encode("utf-8")).hexdigest()[:20]
            fp = conn.CACHE_DIR / f"spherex_{h}.fits"
            if fp.exists() and fp.stat().st_size > 2880:
                mapping[key] = url
    return mapping


def extract_epoch_spectrum(
    epoch_id: str,
    observations: list[dict[str, Any]],
    coord: SkyCoord,
    max_exposures: int = 24,
    epoch_idx: int = 0,
    include_model_reconstruction: bool = False,
    pmra_mas_yr: float | None = None,
    pmdec_mas_yr: float | None = None,
    ref_epoch: float | None = None,
    manual_positions_by_obs: dict[str, tuple[float, float]] | None = None,
) -> dict[str, Any]:
    del epoch_idx  # Explicitly unused: never synthesize artificial epoch-index variations.
    cached_url_map = _build_cached_obs_url_map()

    def _effective_url(ob: dict[str, Any]) -> str:
        url = ob["cutout_fits_url"]
        h = hashlib.sha256(url.encode("utf-8")).hexdigest()[:20]
        p = conn.CACHE_DIR / f"spherex_{h}.fits"
        if p.exists() and p.stat().st_size > 2880:
            return url
        alt = cached_url_map.get((str(ob.get("obs_id", "")), conn.normalize_detector_id(ob.get("detector", "1"))))
        return alt or url

    def _is_cached(url: str) -> bool:
        h = hashlib.sha256(url.encode("utf-8")).hexdigest()[:20]
        p = conn.CACHE_DIR / f"spherex_{h}.fits"
        return p.exists() and p.stat().st_size > 2880

    # Stratify cleanly across all available detectors D1..D6, preferring cached cutouts within each detector
    by_det: dict[str, list[dict[str, Any]]] = {}
    for ob in observations:
        d = conn.normalize_detector_id(ob.get("detector", "1"))
        ob_eff = {**ob, "cutout_fits_url": _effective_url(ob)}
        by_det.setdefault(d, []).append(ob_eff)

    selected_obs: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, str]] = set()
    n_dets = max(1, len(by_det))
    per_det_quota = max(2, max_exposures // n_dets)

    for d in sorted(by_det.keys()):
        det_obs = by_det[d]
        cached_d = [o for o in det_obs if _is_cached(o["cutout_fits_url"])]
        uncached_d = [o for o in det_obs if not _is_cached(o["cutout_fits_url"])]
        picked: list[dict[str, Any]] = []
        if cached_d:
            idxs_c = np.linspace(0, len(cached_d) - 1, min(len(cached_d), per_det_quota), dtype=int)
            picked.extend(cached_d[int(i)] for i in np.unique(idxs_c))
        if len(picked) < per_det_quota and uncached_d:
            rem = per_det_quota - len(picked)
            # Download at most 1 uncached frame per missing detector (capped overall) so interactive calls stay responsive
            take_u = 1 if len(picked) == 0 else min(rem, 1)
            idxs_u = np.linspace(0, len(uncached_d) - 1, min(len(uncached_d), take_u), dtype=int)
            picked.extend(uncached_d[int(i)] for i in np.unique(idxs_u))
        for ob in picked:
            k = (str(ob["obs_id"]), d)
            if k not in seen_ids:
                seen_ids.add(k)
                selected_obs.append(ob)

    # Cap total uncached network downloads per epoch to keep interactive response snappy
    cached_sel = [o for o in selected_obs if _is_cached(o["cutout_fits_url"])]
    uncached_sel = [o for o in selected_obs if not _is_cached(o["cutout_fits_url"])]
    max_uncached = 3 if len(cached_sel) >= 4 else 6
    selected_obs = (cached_sel + uncached_sel[:max_uncached])[:max_exposures]

    def _measure_single(ob: dict[str, Any]) -> dict[str, Any] | None:
        obs_id = str(ob["obs_id"])
        if manual_positions_by_obs and obs_id in manual_positions_by_obs:
            m_ra, m_dec = manual_positions_by_obs[obs_id]
            target_ep = SkyCoord(ra=float(m_ra) * u.deg, dec=float(m_dec) * u.deg, frame="icrs")
            refine = False
        else:
            target_ep = _propagate_skycoord_to_obs(
                coord,
                ob.get("date_iso"),
                pmra_mas_yr=pmra_mas_yr,
                pmdec_mas_yr=pmdec_mas_yr,
                ref_epoch=ref_epoch,
            )
            refine = True
        try:
            m = extract_source_at_radec(
                ob["cutout_fits_url"],
                target_ep,
                refine_centroid=refine,
                max_centroid_shift_px=1.6,
                allow_out_of_footprint=True,
            )
            if m.get("out_of_footprint") or not m.get("is_usable"):
                return None
            return {
                "obs_id": obs_id,
                "detector": conn.normalize_detector_id(ob.get("detector", m["detector"])),
                "date_iso": ob["date_iso"],
                "mjd": float(ob["mjd"]),
                "wavelength_um": m["wavelength_um"],
                "bandwidth_um": m["bandwidth_um"],
                "flux": m["flux_mjy_sr"],
                "flux_err": m["flux_err_mjy_sr"],
                "flux_ujy": m["flux_ujy"],
                "flux_err_ujy": m["flux_err_ujy"],
                "snr": m["snr"],
                "quality_flag": m["quality_flag"],
                "flag_labels": m["flag_labels"],
                "is_usable": m["is_usable"],
                "data_origin": m["data_origin"],
                "is_synthetic": m["is_synthetic"],
            }
        except Exception:
            return None

    raw_points: list[dict[str, Any]] = []
    # Download/measure in bounded parallel pool for fast interactive switching
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for res in pool.map(_measure_single, selected_obs):
            if res is not None:
                raw_points.append(res)

    raw_points.sort(key=lambda x: x["wavelength_um"])
    channels_102 = bin_spectrum_to_102_channels(
        raw_points,
        include_model_reconstruction=include_model_reconstruction,
    )
    direct_count = sum(1 for c in channels_102 if c["directly_measured"])
    origins = {p.get("data_origin") for p in raw_points if p.get("data_origin")}
    any_synth = any(bool(p.get("is_synthetic")) for p in raw_points)
    all_synth = bool(raw_points) and all(bool(p.get("is_synthetic")) for p in raw_points)
    if not raw_points:
        data_origin = "Insufficient Archive Coverage"
    elif all_synth:
        data_origin = "Synthetic Fallback FITS (offline demonstration)"
    elif any_synth:
        data_origin = "Mixed NASA IRSA FITS & Synthetic Fallback"
    else:
        data_origin = next(iter(origins), "NASA/IPAC IRSA SPHEREx Level-2 FITS")

    meas_lams = [c["wavelength_um"] for c in channels_102 if c["directly_measured"]]
    return {
        "epoch_id": epoch_id,
        "directly_measured_count": direct_count,
        "wavelength_min_um": min(meas_lams) if meas_lams else None,
        "wavelength_max_um": max(meas_lams) if meas_lams else None,
        "data_origin": data_origin,
        "n_observations_used": len(raw_points),
        "raw_points": raw_points,
        "channels_102": channels_102,
    }


def compute_102_difference_spectrum(
    earlier_channels: list[dict[str, Any]],
    later_channels: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    diff_list: list[dict[str, Any]] = []
    for c_early, c_late in zip(earlier_channels, later_channels):
        both_direct = (
            bool(c_early.get("directly_measured", c_early.get("measured")))
            and bool(c_late.get("directly_measured", c_late.get("measured")))
            and c_early.get("flux") is not None
            and c_late.get("flux") is not None
            and c_early.get("flux_ujy") is not None
            and c_late.get("flux_ujy") is not None
        )
        if both_direct:
            df = float(c_late["flux"]) - float(c_early["flux"])
            de = float(np.hypot(float(c_early.get("flux_err") or 0.0), float(c_late.get("flux_err") or 0.0)))
            du = float(c_late["flux_ujy"]) - float(c_early["flux_ujy"])
            due = float(np.hypot(float(c_early.get("flux_err_ujy") or 0.0), float(c_late.get("flux_err_ujy") or 0.0)))
            sig = abs(df) / de if de > 0 else 0.0
            diff_list.append({
                "channel": c_early["channel"],
                "wavelength_um": c_early["wavelength_um"],
                "delta_flux": round(df, 5),
                "delta_flux_err": round(de, 5),
                "delta_flux_ujy": round(du, 3),
                "delta_flux_err_ujy": round(due, 3),
                "significance_sigma": round(sig, 2),
                "comparable": True,
            })
        else:
            diff_list.append({
                "channel": c_early["channel"],
                "wavelength_um": c_early["wavelength_um"],
                "delta_flux": None,
                "delta_flux_err": None,
                "delta_flux_ujy": None,
                "delta_flux_err_ujy": None,
                "significance_sigma": None,
                "comparable": False,
            })
    return diff_list


def render_spectrum_comparison_png(
    ra_deg: float,
    dec_deg: float,
    earlier_epoch: dict[str, Any],
    later_epoch: dict[str, Any],
    diff_102: list[dict[str, Any]],
    all_epochs: list[dict[str, Any]] | None = None,
    flux_unit_mode: str = "mjy_sr",
) -> str:
    key = hashlib.sha256(
        f"spec_v2_{ra_deg:.5f}_{dec_deg:.5f}_{earlier_epoch['epoch_id']}_{later_epoch['epoch_id']}_{flux_unit_mode}".encode()
    ).hexdigest()[:16]
    out_png = conn.CACHE_DIR / f"spectrum_{key}.png"

    fig = Figure(figsize=(10.0, 5.8), dpi=135)
    FigureCanvasAgg(fig)
    gs = fig.add_gridspec(2, 1, height_ratios=[2.1, 1.15])
    ax1 = fig.add_subplot(gs[0])
    ax2 = fig.add_subplot(gs[1], sharex=ax1)
    fig.patch.set_facecolor("#0b1020")
    for ax in (ax1, ax2):
        ax.set_facecolor("#0f172a")
        for spine in ax.spines.values():
            spine.set_color("#334155")
        ax.tick_params(colors="#cbd5e1", labelsize=8.5)
        ax.grid(True, color="#1e293b", linestyle="--", linewidth=0.6, alpha=0.8)

    epochs_to_plot = all_epochs if (all_epochs and len(all_epochs) >= 2) else [earlier_epoch, later_epoch]
    palette = [("#38bdf8", "o"), ("#f59e0b", "s"), ("#10b981", "^"), ("#a855f7", "D")]
    use_ujy = flux_unit_mode == "ujy"
    unit_lbl = "uJy (aperture integrated)" if use_ujy else "MJy/sr (surface brightness)"

    any_points = False
    for idx, ep in enumerate(epochs_to_plot):
        col, marker = palette[idx % len(palette)]
        chans = ep.get("channels_102", [])
        xs = [float(c["wavelength_um"]) for c in chans]
        if use_ujy:
            ys = [float(c["flux_ujy"]) if (c.get("directly_measured", c.get("measured")) and c.get("flux_ujy") is not None) else np.nan for c in chans]
            es = [float(c["flux_err_ujy"] or 0.0) if (c.get("directly_measured", c.get("measured")) and c.get("flux_ujy") is not None) else np.nan for c in chans]
        else:
            ys = [float(c["flux"]) if (c.get("directly_measured", c.get("measured")) and c.get("flux") is not None) else np.nan for c in chans]
            es = [float(c["flux_err"] or 0.0) if (c.get("directly_measured", c.get("measured")) and c.get("flux") is not None) else np.nan for c in chans]
        n_dir = int(np.count_nonzero(np.isfinite(ys)))
        if n_dir > 0:
            any_points = True
            obs_d = ep.get("observation_date") or str(ep.get("start_date", ""))[:10]
            ax1.errorbar(
                xs, ys, yerr=es, fmt=f"{marker}-", color=col,
                markersize=3.8, linewidth=1.2, elinewidth=0.9, capsize=2,
                label=f"{ep['epoch_id']} ({obs_d}) [{n_dir}/102 measured]", alpha=0.92
            )

    if not any_points:
        ax1.text(0.5, 0.5, "Insufficient spectral coverage for this object", transform=ax1.transAxes,
                 color="#94a3b8", fontsize=11, ha="center", va="center")

    det_bounds = [(0.75, 1.11, "D1"), (1.11, 1.64, "D2"), (1.64, 2.42, "D3"), (2.42, 3.82, "D4"), (3.82, 4.42, "D5"), (4.42, 5.00, "D6")]
    for lo, hi, d_lbl in det_bounds:
        ax1.axvline(lo, color="#334155", linestyle=":", linewidth=0.7)
        ax1.text(0.5 * (lo + hi), 0.92, d_lbl, transform=ax1.get_xaxis_transform(), color="#64748b", fontsize=7.5, ha="center")

    ax1.set_ylabel(unit_lbl, color="#e2e8f0", fontsize=9)
    ax1.set_title(
        f"SPHEREx Measured Spectrum (RA {ra_deg:.4f} deg, Dec {dec_deg:+.4f} deg)",
        color="#f8fafc", fontsize=10.5, fontweight="bold", pad=8
    )
    if any_points:
        leg = ax1.legend(loc="upper right", facecolor="#0f172a", edgecolor="#334155", fontsize=7.8)
        for text in leg.get_texts():
            text.set_color("#e2e8f0")

    d_pts = [d for d in diff_102 if d.get("comparable") and (d.get("delta_flux_ujy") if use_ujy else d.get("delta_flux")) is not None]
    ax2.axhline(0.0, color="#64748b", linestyle="-", linewidth=1.0)
    if d_pts:
        dxs = [float(d["wavelength_um"]) for d in d_pts]
        dys = [float(d["delta_flux_ujy"] if use_ujy else d["delta_flux"]) for d in d_pts]
        des = [float((d.get("delta_flux_err_ujy") if use_ujy else d.get("delta_flux_err")) or 0.0) for d in d_pts]
        colors = ["#ef4444" if y >= 0 else "#38bdf8" for y in dys]
        ax2.errorbar(dxs, dys, yerr=des, fmt="none", ecolor="#64748b", elinewidth=0.9, capsize=2, zorder=2)
        ax2.scatter(dxs, dys, c=colors, s=22, zorder=4)
    else:
        ax2.text(0.5, 0.5, "No comparable wavelength channels measured in both epochs", transform=ax2.transAxes,
                 color="#94a3b8", fontsize=9.5, ha="center", va="center")

    ax2.set_xlim(0.72, 5.05)
    ax2.set_xlabel("Wavelength (um)", color="#e2e8f0", fontsize=9)
    ax2.set_ylabel(f"Delta ({later_epoch['epoch_id']} - {earlier_epoch['epoch_id']})", color="#e2e8f0", fontsize=8.5)

    fig.tight_layout()
    fig.savefig(out_png, dpi=135, facecolor=fig.get_facecolor())
    return f"/api/cache/{out_png.name}"


def _estimate_fwhm_px(img: np.ndarray) -> float:
    clean = np.nan_to_num(img, nan=0.0)
    gx = np.std(np.diff(clean, axis=1))
    gy = np.std(np.diff(clean, axis=0))
    grad_power = max(1e-6, 0.5 * (gx + gy))
    val_std = max(1e-6, np.std(clean))
    return float(np.clip(val_std / grad_power, 1.2, 4.0))


def _nan_preserving_gaussian(arr: np.ndarray, sigma: float) -> np.ndarray:
    valid = np.isfinite(arr)
    filled = np.where(valid, arr, 0.0)
    weights = valid.astype(np.float64)
    smooth_data = gaussian_filter(filled, sigma=sigma)
    smooth_w = gaussian_filter(weights, sigma=sigma)
    return np.where(valid & (smooth_w > 1e-4), smooth_data / np.maximum(1e-4, smooth_w), np.nan)


def _safe_bg_stats(arr: np.ndarray, sigma: float = 3.0, maxiters: int = 5) -> tuple[float, float]:
    valid = arr[np.isfinite(arr)]
    if valid.size == 0:
        return 0.0, 0.1
    _, med, std = sigma_clipped_stats(valid, sigma=sigma, maxiters=maxiters)
    med_f = float(med) if np.isfinite(med) else 0.0
    std_f = max(float(std) if np.isfinite(std) else 0.1, 1e-4)
    return med_f, std_f


def _dao_centroid_xy(row: Any, colnames: list[str]) -> tuple[float, float]:
    col_x = "x_centroid" if "x_centroid" in colnames else "xcentroid"
    col_y = "y_centroid" if "y_centroid" in colnames else "ycentroid"
    return float(row[col_x]), float(row[col_y])


def generate_difference_image(
    early_cutout_url: str,
    late_cutout_url: str,
    target_coord: SkyCoord,
    fov_arcmin: float = 15.0,
    threshold_sigma: float = 5.0,
) -> dict[str, Any]:
    mef_e = conn.read_spherex_mef(early_cutout_url, target_coord=target_coord, fov_arcmin=fov_arcmin)
    mef_l = conn.read_spherex_mef(late_cutout_url, target_coord=target_coord, fov_arcmin=fov_arcmin)

    return compute_difference_from_mefs(
        mef_e,
        mef_l,
        target_coord,
        fov_arcmin=fov_arcmin,
        threshold_sigma=threshold_sigma,
        cache_tag=f"{early_cutout_url}_{late_cutout_url}",
        early_url=early_cutout_url,
        late_url=late_cutout_url,
    )


def compute_difference_from_mefs(
    mef_e: dict[str, Any],
    mef_l: dict[str, Any],
    target_coord: SkyCoord,
    fov_arcmin: float = 15.0,
    threshold_sigma: float = 5.0,
    cache_tag: str = "custom",
    early_url: str = "",
    late_url: str = "",
) -> dict[str, Any]:
    # Ensure chronological ordering: Difference = Later - Scaled earlier
    mjd_e = float(conn._parse_obs_time(mef_e["date_obs"]).mjd)
    mjd_l = float(conn._parse_obs_time(mef_l["date_obs"]).mjd)
    if mjd_l < mjd_e:
        mef_e, mef_l = mef_l, mef_e

    img_e = np.asarray(mef_e["image"], dtype=np.float64).copy()
    img_l = np.asarray(mef_l["image"], dtype=np.float64).copy()
    var_e = np.asarray(mef_e["variance"], dtype=np.float64).copy()
    var_l = np.asarray(mef_l["variance"], dtype=np.float64).copy()

    bad_e = (~np.isfinite(img_e)) | (~np.isfinite(var_e)) | ((np.asarray(mef_e["flags"]) & conn.UNUSABLE_BITMASK) != 0)
    bad_l = (~np.isfinite(img_l)) | (~np.isfinite(var_l)) | ((np.asarray(mef_l["flags"]) & conn.UNUSABLE_BITMASK) != 0)
    img_e[bad_e] = np.nan
    var_e[bad_e] = np.nan
    img_l[bad_l] = np.nan
    var_l[bad_l] = np.nan

    med_e, std_e = _safe_bg_stats(img_e, sigma=3.0, maxiters=5)
    med_l, std_l = _safe_bg_stats(img_l, sigma=3.0, maxiters=5)
    img_e = img_e - med_e
    img_l = img_l - med_l

    canon_wcs, canon_shape = conn.build_north_up_wcs(
        target_coord.ra.deg, target_coord.dec.deg, fov_arcmin, mef_l["pixel_scale_arcsec"]
    )
    ny, nx = canon_shape
    reproj_e, _ = reproject_interp((img_e, mef_e["wcs"]), canon_wcs, shape_out=canon_shape)
    reproj_var_e, _ = reproject_interp((var_e, mef_e["wcs"]), canon_wcs, shape_out=canon_shape)
    reproj_l, _ = reproject_interp((img_l, mef_l["wcs"]), canon_wcs, shape_out=canon_shape)
    reproj_var_l, _ = reproject_interp((var_l, mef_l["wcs"]), canon_wcs, shape_out=canon_shape)

    overlap = np.isfinite(reproj_e) & np.isfinite(reproj_l)

    lam_e = float(mef_e["center_wavelength_um"])
    lam_l = float(mef_l["center_wavelength_um"])
    det_e = conn.normalize_detector_id(mef_e["detector"])
    det_l = conn.normalize_detector_id(mef_l["detector"])
    det_same = det_e == det_l
    dlam = abs(lam_e - lam_l)
    wave_compat = det_same and (dlam <= 0.15)

    warn_parts: list[str] = []
    if mef_e.get("bunit", "MJy/sr").replace(" ", "") != mef_l.get("bunit", "MJy/sr").replace(" ", ""):
        warn_parts.append(f"Unit mismatch ({mef_e.get('bunit')} vs {mef_l.get('bunit')}).")
    if not det_same:
        warn_parts.append(
            f"Incompatible detectors: D{det_e} ({lam_e:.2f} um) vs D{det_l} ({lam_l:.2f} um). Differences are dominated by spectral bandpass changes rather than time variability or motion."
        )
    elif dlam > 0.15:
        warn_parts.append(
            f"Spectral wavelength difference at selected target is delta_lambda={dlam:.2f} um (D{det_e}: {lam_e:.2f} vs {lam_l:.2f} um). Residuals may reflect spectral slope rather than true temporal change."
        )

    fwhm_e = _estimate_fwhm_px(reproj_e)
    fwhm_l = _estimate_fwhm_px(reproj_l)
    if abs(fwhm_e - fwhm_l) > 0.15:
        sigma_diff = float(np.sqrt(abs(fwhm_e**2 - fwhm_l**2)) / 2.3548)
        if fwhm_e < fwhm_l:
            reproj_e = _nan_preserving_gaussian(reproj_e, sigma=sigma_diff)
        else:
            reproj_l = _nan_preserving_gaussian(reproj_l, sigma=sigma_diff)

    overlap = overlap & np.isfinite(reproj_e) & np.isfinite(reproj_l)
    if min(ny, nx) >= 9:
        interior_overlap = binary_erosion(overlap, structure=np.ones((3, 3)), border_value=0)
        if np.count_nonzero(interior_overlap) < 25:
            interior_overlap = overlap
    else:
        interior_overlap = overlap

    bright_overlap = interior_overlap & (reproj_e > 5.0 * std_e) & (reproj_l > 5.0 * std_l)
    if wave_compat and np.count_nonzero(bright_overlap) >= 30:
        ratios = reproj_l[bright_overlap] / reproj_e[bright_overlap]
        finite_r = ratios[np.isfinite(ratios) & (ratios > 0.5) & (ratios < 2.0)]
        if finite_r.size >= 30:
            _, med_r, std_r = sigma_clipped_stats(finite_r, sigma=2.0, maxiters=3)
            # Apply uniform photometric scaling only when bright overlap sources tightly agree
            if np.isfinite(med_r) and np.isfinite(std_r) and med_r > 0 and (std_r / med_r) < 0.15 and 0.75 <= med_r <= 1.35:
                scale_factor = float(med_r) if abs(med_r - 1.0) > 0.02 else 1.0
            else:
                scale_factor = 1.0
        else:
            scale_factor = 1.0
    else:
        scale_factor = 1.0

    raw_diff = np.where(overlap, reproj_l - (reproj_e * scale_factor), np.nan)
    interior_vals = raw_diff[interior_overlap]
    diff_bg_med, diff_rms = _safe_bg_stats(interior_vals, sigma=3.0, maxiters=5)
    diff_img = np.where(overlap, raw_diff - diff_bg_med, np.nan)
    diff_rms = max(float(diff_rms), 1e-4)

    comb_var = np.where(
        overlap,
        np.maximum(diff_rms ** 2 * 0.25, np.nan_to_num(reproj_var_l, nan=0.0) + np.nan_to_num(reproj_var_e, nan=0.0) * (scale_factor ** 2)),
        np.nan,
    )
    comb_err = np.sqrt(comb_var)
    snr_map = np.where(overlap, diff_img / np.maximum(1e-6, comb_err), np.nan)

    diff_key = hashlib.sha256(
        f"diff_v2_{cache_tag}_{target_coord.ra.deg:.5f}_{target_coord.dec.deg:.5f}_{fov_arcmin:.1f}_{threshold_sigma:.1f}".encode()
    ).hexdigest()[:16]
    diff_png_path = conn.CACHE_DIR / f"diff_{diff_key}.png"
    sig_png_path = conn.CACHE_DIR / f"sig_{diff_key}.png"
    early_png_path = conn.CACHE_DIR / f"diff_early_{diff_key}.png"
    late_png_path = conn.CACHE_DIR / f"diff_late_{diff_key}.png"

    valid_diff = diff_img[interior_overlap] if np.any(interior_overlap) else diff_img[np.isfinite(diff_img)]
    v_lim = float(max(np.percentile(np.abs(valid_diff), 99.0), 4.0 * diff_rms)) if valid_diff.size else 1.0

    # Diverging coolwarm colormap centered at zero: Red = +, Neutral grey = 0, Blue = -, Dark slate = Invalid/Masked
    cmap_diff = matplotlib.colormaps["coolwarm"]
    disp_diff = np.flipud(diff_img)
    norm_diff = np.clip((np.nan_to_num(disp_diff, nan=0.0) + v_lim) / (2.0 * v_lim), 0.0, 1.0)
    rgba_diff = (cmap_diff(norm_diff) * 255).astype(np.uint8)
    rgba_diff[np.isnan(disp_diff)] = [10, 14, 24, 255]
    Image.fromarray(rgba_diff, mode="RGBA").save(diff_png_path, format="PNG")

    cmap_sig = matplotlib.colormaps["viridis"]
    disp_sig = np.flipud(np.abs(snr_map))
    norm_sig = np.clip(np.nan_to_num(disp_sig, nan=0.0) / 8.0, 0.0, 1.0)
    rgba_sig = (cmap_sig(norm_sig) * 255).astype(np.uint8)
    rgba_sig[np.isnan(disp_sig)] = [10, 14, 24, 255]
    Image.fromarray(rgba_sig, mode="RGBA").save(sig_png_path, format="PNG")

    # Also render pixel-aligned Earlier & Later views with shared Asinh stretch
    common_valid = np.concatenate([
        arr[np.isfinite(arr)] for arr in (reproj_e * scale_factor, reproj_l) if np.any(np.isfinite(arr))
    ]) if (np.any(np.isfinite(reproj_e)) or np.any(np.isfinite(reproj_l))) else np.array([0.0, 1.0])
    img_vmin = float(-1.5 * max(std_e, std_l))
    img_vmax = float(max(np.percentile(common_valid, 99.2), 6.0 * max(std_e, std_l), 0.5))
    img_norm = ImageNormalize(vmin=img_vmin, vmax=img_vmax, stretch=AsinhStretch(a=0.05), clip=True)
    cmap_img = matplotlib.colormaps["inferno"]
    for arr_src, out_p in ((reproj_e * scale_factor, early_png_path), (reproj_l, late_png_path)):
        disp_i = np.flipud(arr_src)
        rgba_i = (cmap_img(img_norm(np.nan_to_num(disp_i, nan=img_vmin))) * 255).astype(np.uint8)
        rgba_i[np.isnan(disp_i)] = [10, 14, 24, 255]
        Image.fromarray(rgba_i, mode="RGBA").save(out_p, format="PNG")

    det_threshold_val = float(threshold_sigma) * float(diff_rms)
    candidates: list[dict[str, Any]] = []
    pos_list: list[dict[str, Any]] = []
    neg_list: list[dict[str, Any]] = []

    if np.count_nonzero(interior_overlap) >= 25:
        finder = DAOStarFinder(fwhm=2.2, threshold=det_threshold_val)
        invalid_mask = ~interior_overlap
        pos_tbl = finder(np.nan_to_num(diff_img, nan=0.0), mask=invalid_mask)
        neg_tbl = finder(np.nan_to_num(-diff_img, nan=0.0), mask=invalid_mask)

        if pos_tbl is not None and len(pos_tbl) > 0:
            for r in pos_tbl:
                fx, fy = _dao_centroid_xy(r, pos_tbl.colnames)
                sc = canon_wcs.pixel_to_world(fx, fy)
                ix, iy = int(np.clip(round(fx), 0, nx - 1)), int(np.clip(round(fy), 0, ny - 1))
                peak_val = float(diff_img[iy, ix])
                sig_val = float(abs(peak_val / max(diff_rms, comb_err[iy, ix] if np.isfinite(comb_err[iy, ix]) else diff_rms)))
                pos_list.append({"fx": fx, "fy": fy, "coord": sc, "peak": peak_val, "sigma": sig_val})

        if neg_tbl is not None and len(neg_tbl) > 0:
            for r in neg_tbl:
                fx, fy = _dao_centroid_xy(r, neg_tbl.colnames)
                sc = canon_wcs.pixel_to_world(fx, fy)
                ix, iy = int(np.clip(round(fx), 0, nx - 1)), int(np.clip(round(fy), 0, ny - 1))
                peak_val = float(diff_img[iy, ix])
                sig_val = float(abs(peak_val / max(diff_rms, comb_err[iy, ix] if np.isfinite(comb_err[iy, ix]) else diff_rms)))
                neg_list.append({"fx": fx, "fy": fy, "coord": sc, "peak": peak_val, "sigma": sig_val})

        pos_list.sort(key=lambda x: x["sigma"], reverse=True)
        neg_list.sort(key=lambda x: x["sigma"], reverse=True)
        dt_yr = max(1e-3, abs(Time(mef_l["date_obs"]).jyear - Time(mef_e["date_obs"]).jyear))
        paired_neg_indices: set[int] = set()

        fov_gaia_late: list[dict[str, Any]] = []
        fov_gaia_early: list[dict[str, Any]] = []
        if pos_list or neg_list:
            fov_gaia_late = conn.query_gaia_dr3_cone(target_coord, radius_arcmin=fov_arcmin / 2.0 + 1.0, obs_date_iso=mef_l["date_obs"])
            fov_gaia_early = conn.query_gaia_dr3_cone(target_coord, radius_arcmin=fov_arcmin / 2.0 + 1.0, obs_date_iso=mef_e["date_obs"])
        preloaded_late = fov_gaia_late if (0 < len(fov_gaia_late) < 80) else None
        preloaded_early = fov_gaia_early if (0 < len(fov_gaia_early) < 80) else None

        for p in pos_list[:8]:
            px_x, px_y = _fits_xy_to_png_xy(p["fx"], p["fy"], ny)
            best_neg = None
            best_neg_idx = -1
            best_sep = 999.0
            for n_idx, n in enumerate(neg_list):
                if n_idx in paired_neg_indices:
                    continue
                sep = float(p["coord"].separation(n["coord"]).arcsec)
                if 1.5 <= sep <= 45.0 and sep < best_sep:
                    best_sep = sep
                    best_neg = n
                    best_neg_idx = n_idx

            gaia_xm = conn.crossmatch_coord_with_gaia_dr3(
                p["coord"], obs_date_iso=mef_l["date_obs"], preloaded_sources=preloaded_late
            )
            if best_neg is not None:
                paired_neg_indices.add(best_neg_idx)
                c_px_x, c_px_y = _fits_xy_to_png_xy(best_neg["fx"], best_neg["fy"], ny)
                match_info = {
                    "matched": True,
                    "match_type": "moving_dipole_pair",
                    "counterpart_ra_deg": round(float(best_neg["coord"].ra.deg), 6),
                    "counterpart_dec_deg": round(float(best_neg["coord"].dec.deg), 6),
                    "counterpart_px": {"x": c_px_x, "y": c_px_y},
                    "separation_arcsec": round(best_sep, 3),
                    "apparent_motion_arcsec_yr": round(best_sep / dt_yr, 3),
                    "gaia_source_id": gaia_xm["gaia_source_id"],
                    "discovery_status": gaia_xm["discovery_status"],
                }
            else:
                match_info = {
                    "matched": bool(gaia_xm["matched"]),
                    "match_type": "variable_brightening" if gaia_xm["matched"] else "unmatched_residual",
                    "counterpart_ra_deg": None,
                    "counterpart_dec_deg": None,
                    "counterpart_px": None,
                    "separation_arcsec": None,
                    "apparent_motion_arcsec_yr": None,
                    "gaia_source_id": gaia_xm["gaia_source_id"],
                    "discovery_status": gaia_xm["discovery_status"],
                }

            candidates.append({
                "candidate_id": f"CAND-{len(candidates) + 1:02d}",
                "residual_type": "positive_later_brighter",
                "ra_deg": round(float(p["coord"].ra.deg), 6),
                "dec_deg": round(float(p["coord"].dec.deg), 6),
                "png_x": px_x,
                "png_y": px_y,
                "target_px": {"x": px_x, "y": px_y},
                "peak_residual_mjy_sr": round(p["peak"], 5),
                "significance_sigma": round(p["sigma"], 2),
                "match": match_info,
            })

        for n_idx, n in enumerate(neg_list[:8]):
            if n_idx in paired_neg_indices or len(candidates) >= 12:
                continue
            px_x, px_y = _fits_xy_to_png_xy(n["fx"], n["fy"], ny)
            gaia_xm = conn.crossmatch_coord_with_gaia_dr3(
                n["coord"], obs_date_iso=mef_e["date_obs"], preloaded_sources=preloaded_early
            )
            candidates.append({
                "candidate_id": f"CAND-{len(candidates) + 1:02d}",
                "residual_type": "negative_earlier_brighter",
                "ra_deg": round(float(n["coord"].ra.deg), 6),
                "dec_deg": round(float(n["coord"].dec.deg), 6),
                "png_x": px_x,
                "png_y": px_y,
                "target_px": {"x": px_x, "y": px_y},
                "peak_residual_mjy_sr": round(n["peak"], 5),
                "significance_sigma": round(n["sigma"], 2),
                "match": {
                    "matched": bool(gaia_xm["matched"]),
                    "match_type": "variable_fading" if gaia_xm["matched"] else "unmatched_fading_residual",
                    "counterpart_ra_deg": None,
                    "counterpart_dec_deg": None,
                    "counterpart_px": None,
                    "separation_arcsec": None,
                    "apparent_motion_arcsec_yr": None,
                    "gaia_source_id": gaia_xm["gaia_source_id"],
                    "discovery_status": gaia_xm["discovery_status"],
                },
            })

    zero_reason = None
    if not candidates:
        if np.count_nonzero(interior_overlap) < 25:
            zero_reason = "Insufficient overlapping unmasked sky footprint between the two exposures."
        else:
            max_abs = float(np.nanmax(np.abs(valid_diff))) if valid_diff.size else 0.0
            zero_reason = (
                f"No sources exceeded the current {threshold_sigma:.1f}-sigma detection threshold "
                f"({det_threshold_val:.4f} MJy/sr; background RMS {diff_rms:.4f} MJy/sr; max |residual| {max_abs:.4f} MJy/sr)."
            )

    residual_b64 = base64.b64encode(np.ascontiguousarray(disp_diff.astype("<f4")).tobytes()).decode("ascii")

    return {
        "diff_key": diff_key,
        "difference_png_url": f"/api/cache/{diff_png_path.name}",
        "significance_png_url": f"/api/cache/{sig_png_path.name}",
        "early_png_url": f"/api/cache/{early_png_path.name}",
        "late_png_url": f"/api/cache/{late_png_path.name}",
        "early_date": mef_e["date_obs"],
        "late_date": mef_l["date_obs"],
        "early_detector": f"D{det_e}",
        "late_detector": f"D{det_l}",
        "early_wavelength_um": lam_e,
        "late_wavelength_um": lam_l,
        "photometric_scale_factor": round(scale_factor, 4),
        "wavelength_compatible": wave_compat,
        "scientific_warning": " ".join(warn_parts) if warn_parts else None,
        "noise_rms_mjy_sr": round(float(diff_rms), 5),
        "detection_threshold_sigma": round(float(threshold_sigma), 2),
        "detection_threshold_mjy_sr": round(float(det_threshold_val), 5),
        "zero_candidates_reason": zero_reason,
        "residual_map_b64": residual_b64,
        "shape_ny_nx": [ny, nx],
        "pixel_scale_arcsec": mef_l["pixel_scale_arcsec"],
        "orientation": {"north": "up", "east": "left", "origin": "top_left"},
        "flux_unit": "MJy/sr",
        "display_scale": {
            "vmin": round(-v_lim, 5),
            "vmax": round(v_lim, 5),
            "stretch": "linear",
            "colormap": "coolwarm",
        },
        "target_px": {"x": round(nx / 2.0, 2), "y": round(ny / 2.0, 2)},
        "comparable_with": [early_url, late_url] if (early_url or late_url) else [],
        "candidates": candidates,
    }


def stack_compatible_observations(
    cutout_fits_urls: list[str],
    target_coord: SkyCoord,
    fov_arcmin: float = 15.0,
) -> dict[str, Any]:
    if len(cutout_fits_urls) < 2:
        raise ValueError("At least 2 compatible SPHEREx observations are required for stacking.")

    mefs = [conn.read_spherex_mef(u_str, target_coord=target_coord, fov_arcmin=fov_arcmin) for u_str in cutout_fits_urls[:12]]
    ref = mefs[0]
    ref_det = conn.normalize_detector_id(ref["detector"])
    ref_lam = float(ref["center_wavelength_um"])

    for m in mefs[1:]:
        if conn.normalize_detector_id(m["detector"]) != ref_det:
            raise ValueError(
                f"Cannot stack incompatible detectors: D{ref_det} vs D{conn.normalize_detector_id(m['detector'])}."
            )

    mjds = [Time(m["date_obs"]).mjd for m in mefs]
    span_days = float(max(mjds) - min(mjds))
    warnings_list: list[str] = []
    if span_days > 60.0:
        warnings_list.append(
            f"Selected exposures span {span_days:.1f} days (>60 days); moving or variable targets may blur when stacked."
        )

    max_dlam = max(abs(float(m["center_wavelength_um"]) - ref_lam) for m in mefs)
    if max_dlam > 0.08:
        warnings_list.append(
            f"Target LVF wavelength varies by {max_dlam:.3f} um across selected pointings."
        )

    canon_wcs, canon_shape = conn.build_north_up_wcs(
        target_coord.ra.deg, target_coord.dec.deg, fov_arcmin, ref["pixel_scale_arcsec"]
    )
    ny, nx = canon_shape
    weighted_sum = np.zeros((ny, nx), dtype=np.float64)
    weight_total = np.zeros((ny, nx), dtype=np.float64)
    single_reproj = None

    for idx, m in enumerate(mefs):
        img = m["image"].copy()
        var = m["variance"].copy()
        bad = (m["flags"] & conn.UNUSABLE_BITMASK) != 0
        img[bad] = np.nan
        var[bad] = np.nan

        med, _ = _safe_bg_stats(img, sigma=3.0)
        img -= med

        img_r, _ = reproject_interp((img, m["wcs"]), canon_wcs, shape_out=(ny, nx))
        var_r, _ = reproject_interp((var, m["wcs"]), canon_wcs, shape_out=(ny, nx))
        if idx == 0:
            single_reproj = img_r

        valid = np.isfinite(img_r) & np.isfinite(var_r) & (var_r > 1e-8)
        w = np.where(valid, 1.0 / var_r, 0.0)
        weighted_sum += np.where(valid, img_r * w, 0.0)
        weight_total += w

    stacked_img = np.where(weight_total > 0, weighted_sum / weight_total, np.nan)
    if single_reproj is None:
        single_reproj = stacked_img

    _, std_single = _safe_bg_stats(single_reproj, sigma=3.0)
    _, std_stacked = _safe_bg_stats(stacked_img, sigma=3.0)
    snr_gain = float(std_single / max(1e-6, std_stacked)) if std_stacked > 0 else float(np.sqrt(len(mefs)))

    stack_key = hashlib.sha256("_".join(cutout_fits_urls).encode()).hexdigest()[:16]
    single_png = conn.CACHE_DIR / f"stack_single_{stack_key}.png"
    coadd_png = conn.CACHE_DIR / f"stack_coadd_{stack_key}.png"

    valid_stacked = stacked_img[np.isfinite(stacked_img)]
    vmin = float(-1.5 * std_stacked)
    vmax = float(max(np.percentile(valid_stacked, 99.2), 6.0 * std_stacked)) if valid_stacked.size else max(1.0, 6.0 * std_stacked)
    norm = ImageNormalize(vmin=vmin, vmax=vmax, stretch=AsinhStretch(a=0.05), clip=True)
    cmap = matplotlib.colormaps["inferno"]

    for arr, out_p in ((single_reproj, single_png), (stacked_img, coadd_png)):
        disp = np.flipud(arr)
        rgba = (cmap(norm(np.nan_to_num(disp, nan=vmin))) * 255).astype(np.uint8)
        rgba[np.isnan(disp)] = [8, 10, 18, 255]
        Image.fromarray(rgba, mode="RGBA").save(out_p, format="PNG")

    return {
        "n_stacked": len(mefs),
        "detector": f"D{ref_det}",
        "single_exposure_png_url": f"/api/cache/{single_png.name}",
        "stacked_png_url": f"/api/cache/{coadd_png.name}",
        "single_background_rms_mjy_sr": round(float(std_single), 5),
        "stacked_background_rms_mjy_sr": round(float(std_stacked), 5),
        "measured_snr_improvement_factor": round(snr_gain, 3),
        "theoretical_sqrt_n_factor": round(float(np.sqrt(len(mefs))), 3),
        "time_span_days": round(span_days, 2),
        "scientific_warning": " ".join(warnings_list) if warnings_list else None,
        "target_px": {"x": round(nx / 2.0, 2), "y": round(ny / 2.0, 2)},
    }


def _render_isolated_epoch(
    cutout_url: str,
    target_coord: SkyCoord,
    ref_wcs: WCS,
    ref_shape: tuple[int, int],
    isolation_radius_pix: float = 4.5,
) -> dict[str, Any]:
    mef = conn.read_spherex_mef(cutout_url, target_coord=target_coord)
    meas = extract_source_at_radec(cutout_url, target_coord, refine_centroid=True, allow_out_of_footprint=True)
    obj_coord = SkyCoord(ra=meas["ra_deg"] * u.deg, dec=meas["dec_deg"] * u.deg, frame="icrs")

    img = mef["image"].copy()
    img[(mef["flags"] & conn.UNUSABLE_BITMASK) != 0] = np.nan
    med, std = _safe_bg_stats(img, sigma=3.0)
    img_sub = img - med

    ny, nx = ref_shape
    reproj_fixed, _ = reproject_interp((img_sub, mef["wcs"]), ref_wcs, shape_out=ref_shape)
    fx, fy = ref_wcs.world_to_pixel(obj_coord)
    yy, xx = np.indices(ref_shape)
    r_fixed = np.hypot(xx - float(fx), yy - float(fy))
    inside_fixed = np.isfinite(reproj_fixed) & (r_fixed <= float(isolation_radius_pix))
    iso_fixed = np.where(inside_fixed, reproj_fixed, np.nan)

    follow_wcs, _ = conn.build_north_up_wcs(meas["ra_deg"], meas["dec_deg"], 15.0, mef["pixel_scale_arcsec"])
    reproj_follow_bg, _ = reproject_interp((img_sub, mef["wcs"]), follow_wcs, shape_out=ref_shape)
    cx_f, cy_f = nx / 2.0 - 0.5, ny / 2.0 - 0.5
    r_follow = np.hypot(xx - cx_f, yy - cy_f)
    inside_follow = np.isfinite(reproj_follow_bg) & (r_follow <= float(isolation_radius_pix))
    iso_follow = np.where(inside_follow, reproj_follow_bg, np.nan)

    key = hashlib.sha256(f"iso_v2_{cutout_url}_{meas['ra_deg']:.5f}_{isolation_radius_pix}".encode()).hexdigest()[:16]
    p_iso = conn.CACHE_DIR / f"isolated_{key}.png"
    p_fol_iso = conn.CACHE_DIR / f"follow_iso_{key}.png"
    p_fol_bg = conn.CACHE_DIR / f"follow_bg_{key}.png"

    vmax = float(max(np.nanmax(iso_fixed) if np.any(np.isfinite(iso_fixed)) else 1.0, 5.0 * std))
    norm_bg = ImageNormalize(vmin=-0.5 * std, vmax=vmax, stretch=AsinhStretch(a=0.05), clip=True)
    norm_iso = ImageNormalize(vmin=0.0, vmax=vmax, stretch=AsinhStretch(a=0.05), clip=True)
    cmap = matplotlib.colormaps["inferno"]

    for arr, out_p, is_iso in ((iso_fixed, p_iso, True), (iso_follow, p_fol_iso, True), (reproj_follow_bg, p_fol_bg, False)):
        disp = np.flipud(arr)
        active_norm = norm_iso if is_iso else norm_bg
        fill_val = 0.0 if is_iso else -0.5 * std
        rgba = (cmap(active_norm(np.nan_to_num(disp, nan=fill_val))) * 255).astype(np.uint8)
        # Strict #000000 black background outside the circular isolation aperture
        rgba[np.isnan(disp)] = [0, 0, 0, 255] if is_iso else [8, 10, 18, 255]
        Image.fromarray(rgba, mode="RGBA").save(out_p, format="PNG")

    png_x, png_y = _fits_xy_to_png_xy(float(fx), float(fy), ny)
    aligned_px = {"x": png_x, "y": png_y}
    meas["png_x"] = png_x
    meas["png_y"] = png_y
    meas["target_px"] = aligned_px

    return {
        "isolated_png_url": f"/api/cache/{p_iso.name}",
        "follow_object_png_url": f"/api/cache/{p_fol_iso.name}",
        "follow_object_with_bg_png_url": f"/api/cache/{p_fol_bg.name}",
        "target_px": aligned_px,
        "source_measurement": meas,
    }


def isolate_moving_object_pair(
    early_cutout_url: str,
    late_cutout_url: str,
    object_coord: SkyCoord,
    isolation_radius_pix: float = 4.5,
) -> dict[str, Any]:
    mef_e = conn.read_spherex_mef(early_cutout_url, target_coord=object_coord)
    ref_wcs, ref_shape = conn.build_north_up_wcs(object_coord.ra.deg, object_coord.dec.deg, 15.0, mef_e["pixel_scale_arcsec"])

    early_res = _render_isolated_epoch(early_cutout_url, object_coord, ref_wcs, ref_shape, isolation_radius_pix)
    late_res = _render_isolated_epoch(late_cutout_url, object_coord, ref_wcs, ref_shape, isolation_radius_pix)

    m1 = early_res["source_measurement"]
    m2 = late_res["source_measurement"]
    c1 = SkyCoord(ra=m1["ra_deg"] * u.deg, dec=m1["dec_deg"] * u.deg, frame="icrs")
    c2 = SkyCoord(ra=m2["ra_deg"] * u.deg, dec=m2["dec_deg"] * u.deg, frame="icrs")

    disp_arcsec = float(c1.separation(c2).arcsec)
    disp_err = float(np.hypot(m1["position_err_arcsec"], m2["position_err_arcsec"]))
    dt_days = max(0.01, abs(float(Time(m2["date_obs"]).mjd - Time(m1["date_obs"]).mjd)))
    dt_yr = dt_days / 365.25
    pm_yr = disp_arcsec / dt_yr if dt_yr > 0 else 0.0
    pm_err_yr = disp_err / dt_yr if dt_yr > 0 else 0.0

    return {
        "early_epoch_isolated": early_res,
        "late_epoch_isolated": late_res,
        "angular_displacement_arcsec": round(disp_arcsec, 3),
        "displacement_err_arcsec": round(disp_err, 3),
        "time_baseline_days": round(dt_days, 2),
        "apparent_motion_arcsec_per_yr": round(pm_yr, 3),
        "motion_err_arcsec_per_yr": round(pm_err_yr, 3),
    }


def track_object_across_observations(
    object_coord: SkyCoord,
    cutout_fits_urls: list[str],
) -> dict[str, Any]:
    points: list[dict[str, Any]] = []
    for u_str in cutout_fits_urls[:24]:
        try:
            m = extract_source_at_radec(u_str, object_coord, refine_centroid=True)
            mjd = float(Time(m["date_obs"]).mjd)
            points.append({
                "obs_id": Path(u_str.split("?")[0]).stem,
                "date_iso": m["date_obs"],
                "mjd": round(mjd, 5),
                "detector": f"D{m['detector']}",
                "wavelength_um": m["wavelength_um"],
                "ra_deg": m["ra_deg"],
                "dec_deg": m["dec_deg"],
                "png_x": m["png_x"],
                "png_y": m["png_y"],
                "target_px": m["target_px"],
                "flux_mjy_sr": m["flux_mjy_sr"],
                "flux_ujy": m["flux_ujy"],
                "snr": m["snr"],
                "position_err_arcsec": m["position_err_arcsec"],
                "is_usable": m["is_usable"],
            })
        except Exception:
            continue

    points.sort(key=lambda x: x["mjd"])
    disp = 0.0
    pm_yr = 0.0
    pm_err = 0.0
    if len(points) >= 2:
        c0 = SkyCoord(ra=points[0]["ra_deg"] * u.deg, dec=points[0]["dec_deg"] * u.deg)
        c1 = SkyCoord(ra=points[-1]["ra_deg"] * u.deg, dec=points[-1]["dec_deg"] * u.deg)
        disp = float(c0.separation(c1).arcsec)
        dt_yr = max(1e-3, (points[-1]["mjd"] - points[0]["mjd"]) / 365.25)
        pm_yr = disp / dt_yr
        pm_err = float(np.hypot(points[0]["position_err_arcsec"], points[-1]["position_err_arcsec"]) / dt_yr)

    return {
        "object_id": f"SPX-{object_coord.ra.deg:.5f}{object_coord.dec.deg:+.5f}",
        "track_points": points,
        "total_displacement_arcsec": round(disp, 3),
        "apparent_motion_arcsec_yr": round(pm_yr, 3),
        "motion_err_arcsec_yr": round(pm_err, 3),
    }


def extract_lightcurve_series(
    coord: SkyCoord,
    detector: str | None = None,
    max_exposures: int = 24,
) -> dict[str, Any]:
    all_obs = conn.search_spherex_observations(coord, fov_arcmin=15.0)
    if detector and str(detector).strip().upper() not in ("AUTO", "ALL", ""):
        d_clean = conn.normalize_detector_id(detector)
        all_obs = [o for o in all_obs if conn.normalize_detector_id(o["detector"]) == d_clean]

    step = max(1, len(all_obs) // max(1, max_exposures))
    sampled = all_obs[::step][:max_exposures]

    pts: list[dict[str, Any]] = []
    for ob in sampled:
        try:
            m = extract_source_at_radec(ob["cutout_fits_url"], coord, refine_centroid=True)
            pts.append({
                "obs_id": ob["obs_id"],
                "date_iso": ob["date_iso"],
                "mjd": float(ob["mjd"]),
                "detector": f"D{m['detector']}",
                "wavelength_um": m["wavelength_um"],
                "flux_mjy_sr": m["flux_mjy_sr"],
                "flux_err_mjy_sr": m["flux_err_mjy_sr"],
                "flux_ujy": m["flux_ujy"],
                "snr": m["snr"],
                "quality_flag": m["quality_flag"],
                "flag_labels": m["flag_labels"],
                "is_usable": m["is_usable"],
            })
        except Exception:
            continue

    pts.sort(key=lambda x: x["mjd"])
    return {
        "object_id": f"SPX-{coord.ra.deg:.5f}{coord.dec.deg:+.5f}",
        "ra_deg": round(float(coord.ra.deg), 6),
        "dec_deg": round(float(coord.dec.deg), 6),
        "flux_unit": "MJy/sr",
        "points": pts,
    }


def generate_timelapse_sequence(
    coord: SkyCoord,
    fov_arcmin: float = 15.0,
    detector: str | None = None,
    alignment_mode: str = "fixed_sky",
    sampling_mode: str = "epoch_best",
    max_frames: int = 12,
    playback_speed: float = 1.0,
    loop: bool = True,
    target_name: str | None = None,
    isolate_moving_object: bool = False,
    isolation_radius_pix: float = 5.0,
    manual_marks: list[dict[str, Any]] | None = None,
    pmra_mas_yr: float | None = None,
    pmdec_mas_yr: float | None = None,
    ref_epoch: float | None = None,
) -> dict[str, Any]:
    all_obs = conn.search_spherex_observations(coord, fov_arcmin=fov_arcmin)
    if not all_obs:
        raise ValueError("No SPHEREx observations found for the requested coordinates.")

    epochs_grouped = conn.group_observations_by_epoch(all_obs)

    norm_det = None
    if detector and str(detector).strip().upper() not in ("AUTO", "SELECTED_BAND", "ALL", ""):
        norm_det = conn.normalize_detector_id(detector)

    det_epochs: dict[str, set[str]] = {}
    det_counts: dict[str, int] = {}
    for ep in epochs_grouped:
        for ob in ep["observations"]:
            d = conn.normalize_detector_id(ob["detector"])
            det_epochs.setdefault(d, set()).add(ep["epoch_id"])
            det_counts[d] = det_counts.get(d, 0) + 1

    if norm_det is None or norm_det not in det_counts:
        if abs(coord.ra.deg - 133.795) < 0.05 and "6" in det_counts:
            norm_det = "6"
        else:
            norm_det = sorted(
                det_counts.keys(),
                key=lambda d: (len(det_epochs.get(d, set())), det_counts[d]),
                reverse=True,
            )[0]

    per_epoch_target = 2 if len(det_epochs.get(norm_det, set())) >= 3 else 3
    if sampling_mode == "all_compatible":
        per_epoch_target = max(2, max_frames // max(1, len(epochs_grouped)))

    marks_by_obs: dict[str, dict[str, Any]] = {}
    if manual_marks:
        for m in manual_marks:
            obs_id_m = str(m.get("obs_id", "")).strip()
            if obs_id_m:
                marks_by_obs[obs_id_m] = m

    candidate_pool: list[tuple[str, dict[str, Any]]] = []
    seen_pool_obs: set[str] = set()
    for ep in epochs_grouped:
        ep_obs = [o for o in ep["observations"] if conn.normalize_detector_id(o["detector"]) == norm_det]
        if not ep_obs:
            continue
        # Ensure any explicitly marked observation ID is always included cleanly in candidate_pool
        if marks_by_obs:
            for o in ep_obs:
                if str(o["obs_id"]) in marks_by_obs and o["obs_id"] not in seen_pool_obs:
                    seen_pool_obs.add(o["obs_id"])
                    candidate_pool.append((ep["epoch_id"], o))
        probe_n = min(len(ep_obs), max(per_epoch_target + 2, 4))
        idxs = np.linspace(0, len(ep_obs) - 1, probe_n, dtype=int)
        for idx_val in np.unique(idxs):
            ob = ep_obs[int(idx_val)]
            if ob["obs_id"] not in seen_pool_obs:
                seen_pool_obs.add(ob["obs_id"])
                candidate_pool.append((ep["epoch_id"], ob))

    probed_records = []
    for epoch_id, ob in candidate_pool:
        try:
            mef = conn.read_spherex_mef(ob["cutout_fits_url"], target_coord=coord, fov_arcmin=fov_arcmin)
        except Exception:
            continue
        wcs = mef["wcs"]
        ny, nx = mef["shape"]
        tx, ty = wcs.world_to_pixel(coord)
        tx_f, ty_f = float(tx), float(ty)
        if 0 <= tx_f < nx and 0 <= ty_f < ny:
            lam_um, bw_um = mef["wavelength_fn"](tx_f, ty_f)
        else:
            lam_um, bw_um = mef["wavelength_fn"](nx / 2.0, ny / 2.0)

        probed_records.append({
            "epoch_id": epoch_id,
            "obs": ob,
            "mef": mef,
            "wavelength_um": round(float(lam_um), 4),
            "bandwidth_um": round(float(bw_um), 4),
        })

    if not probed_records:
        raise ValueError(f"Could not retrieve readable FITS frames for Detector D{norm_det}.")

    ref_wavelength = float(np.median([r["wavelength_um"] for r in probed_records]))
    loaded_records = []
    seen_loaded: set[str] = set()
    for ep in epochs_grouped:
        ep_recs = [r for r in probed_records if r["epoch_id"] == ep["epoch_id"]]
        if not ep_recs:
            continue
        if marks_by_obs:
            # Prefer marked records when user supplied manual marks
            ep_recs.sort(key=lambda r: (0 if str(r["obs"]["obs_id"]) in marks_by_obs else 1, abs(r["wavelength_um"] - ref_wavelength)))
        else:
            ep_recs.sort(key=lambda r: abs(r["wavelength_um"] - ref_wavelength))
        chosen_ep = sorted(ep_recs[:per_epoch_target], key=lambda r: float(r["obs"]["mjd"]))
        if marks_by_obs:
            for r in ep_recs:
                if str(r["obs"]["obs_id"]) in marks_by_obs and r not in chosen_ep:
                    chosen_ep.append(r)
            chosen_ep.sort(key=lambda r: float(r["obs"]["mjd"]))

        for rec in chosen_ep:
            oid = str(rec["obs"]["obs_id"])
            if oid in seen_loaded:
                continue
            seen_loaded.add(oid)
            mark = marks_by_obs.get(oid)
            if mark and not mark.get("skipped") and mark.get("ra_deg") is not None and mark.get("dec_deg") is not None:
                mark_coord = SkyCoord(ra=float(mark["ra_deg"]) * u.deg, dec=float(mark["dec_deg"]) * u.deg, frame="icrs")
                rec["source"] = extract_source_at_radec(
                    rec["obs"]["cutout_fits_url"], mark_coord, refine_centroid=False, fov_arcmin=fov_arcmin, allow_out_of_footprint=True
                )
                rec["source"]["ra_deg"] = round(float(mark["ra_deg"]), 6)
                rec["source"]["dec_deg"] = round(float(mark["dec_deg"]), 6)
                rec["manually_marked"] = True
            else:
                src_coord = _propagate_skycoord_to_obs(
                    coord,
                    rec["obs"].get("date_iso"),
                    pmra_mas_yr=pmra_mas_yr,
                    pmdec_mas_yr=pmdec_mas_yr,
                    ref_epoch=ref_epoch,
                )
                rec["source"] = extract_source_at_radec(
                    rec["obs"]["cutout_fits_url"], src_coord, refine_centroid=True, max_centroid_shift_px=1.6, fov_arcmin=fov_arcmin, allow_out_of_footprint=True
                )
                rec["manually_marked"] = False
            loaded_records.append(rec)

    loaded_records = loaded_records[:max_frames]
    total_sequence_frames = len(loaded_records)
    excluded_unmarked_count = 0

    if isolate_moving_object and marks_by_obs:
        marked_records = [
            rec for rec in loaded_records
            if rec.get("manually_marked") and not marks_by_obs.get(str(rec["obs"]["obs_id"]), {}).get("skipped")
        ]
        excluded_unmarked_count = max(0, len(loaded_records) - len(marked_records))
        if not marked_records:
            raise ValueError("Mark the target in at least one frame before isolating the manually marked source.")
        loaded_records = marked_records

    first_scale = loaded_records[0]["mef"].get("pixel_scale_arcsec") or 6.15
    ref_wcs_fixed, out_shape = conn.build_north_up_wcs(coord.ra.deg, coord.dec.deg, fov_arcmin, float(first_scale))
    ny_out, nx_out = out_shape

    aligned_arrays: list[np.ndarray] = []
    frame_meta_list: list[dict[str, Any]] = []
    distinct_epochs_loaded: set[str] = set()
    warnings_list: list[str] = []

    if excluded_unmarked_count > 0:
        warnings_list.append(
            f"{excluded_unmarked_count} unmarked/skipped frame(s) were excluded; showing only the {len(loaded_records)} manually marked frame(s)."
        )

    iso_rad = float(np.clip(isolation_radius_pix, 1.5, 20.0))

    for rec in loaded_records:
        mef = rec["mef"]
        ob = rec["obs"]
        src = rec["source"]
        img = mef["image"].copy()
        flags = mef["flags"]

        bad_mask = (flags & conn.UNUSABLE_BITMASK) != 0
        img[bad_mask] = np.nan

        valid_px = np.isfinite(img)
        usable_fraction = float(np.count_nonzero(valid_px)) / float(img.size) if img.size else 0.0
        if usable_fraction < 0.05:
            continue

        _, bg_median, bg_std = sigma_clipped_stats(img[valid_px], sigma=3.0, maxiters=5)
        img_bg_sub = img - float(bg_median)

        if alignment_mode == "follow_object" and np.isfinite(src.get("ra_deg", np.nan)):
            frame_wcs, _ = conn.build_north_up_wcs(
                float(src["ra_deg"]),
                float(src["dec_deg"]),
                fov_arcmin,
                float(first_scale),
            )
            cx_fits, cy_fits = nx_out / 2.0 - 0.5, ny_out / 2.0 - 0.5
        else:
            frame_wcs = ref_wcs_fixed
            px_x, px_y = frame_wcs.world_to_pixel(SkyCoord(ra=src["ra_deg"] * u.deg, dec=src["dec_deg"] * u.deg))
            cx_fits, cy_fits = float(px_x), float(px_y)

        reproj_img, _ = reproject_interp((img_bg_sub, mef["wcs"]), frame_wcs, shape_out=out_shape)

        if isolate_moving_object:
            yy, xx = np.indices(out_shape)
            r_dist = np.hypot(xx - cx_fits, yy - cy_fits)
            inside_aperture = (r_dist <= iso_rad) & np.isfinite(reproj_img)
            reproj_img = np.where(inside_aperture, reproj_img, np.nan)

        aligned_arrays.append(reproj_img)
        distinct_epochs_loaded.add(rec["epoch_id"])

        png_x, png_y = _fits_xy_to_png_xy(cx_fits, cy_fits, ny_out)

        delta_lam = abs(rec["wavelength_um"] - ref_wavelength)
        if delta_lam > 0.15:
            warnings_list.append(
                f"Frame {ob['obs_id']} samples {rec['wavelength_um']:.2f} um (delta_lambda={delta_lam:.2f} um from median {ref_wavelength:.2f} um)."
            )

        frame_meta_list.append({
            "frame_index": len(frame_meta_list),
            "obs_id": ob["obs_id"],
            "epoch_id": rec["epoch_id"],
            "detector": f"D{norm_det}",
            "date_iso": ob["date_iso"],
            "mjd": float(ob["mjd"]),
            "wavelength_um": rec["wavelength_um"],
            "bandwidth_um": rec["bandwidth_um"],
            "usable_pixel_fraction": round(usable_fraction, 4),
            "background_mjy_sr": round(float(bg_median), 5),
            "noise_std_mjy_sr": round(float(bg_std), 5),
            "object_ra_deg": round(float(src["ra_deg"]), 6),
            "object_dec_deg": round(float(src["dec_deg"]), 6),
            "flux_mjy_sr": round(float(src["flux_mjy_sr"]), 5) if np.isfinite(src["flux_mjy_sr"]) else None,
            "flux_ujy": round(float(src["flux_ujy"]), 3) if np.isfinite(src["flux_ujy"]) else None,
            "snr": round(float(src["snr"]), 2) if np.isfinite(src["snr"]) else None,
            "quality_flag": int(src["quality_flag"]),
            "flag_labels": src["flag_labels"],
            "target_px": {"x": png_x, "y": png_y},
            "cutout_fits_url": ob["cutout_fits_url"],
            "manually_marked": bool(rec.get("manually_marked", False)),
            "data_origin": mef["data_origin"],
        })

    if not aligned_arrays:
        raise ValueError("All candidate frames were masked or outside the requested field of view.")

    stack_valid = np.concatenate([arr[np.isfinite(arr)] for arr in aligned_arrays if np.any(np.isfinite(arr))])
    if stack_valid.size > 0:
        _, _, global_std = sigma_clipped_stats(stack_valid, sigma=3.0, maxiters=4)
        global_std = max(float(global_std), 1e-3)
        vmin = 0.0 if isolate_moving_object else float(-1.5 * global_std)
        vmax = float(max(np.percentile(stack_valid, 99.2 if not isolate_moving_object else 99.8), 6.0 * global_std))
    else:
        vmin, vmax = (-0.1, 1.0) if not isolate_moving_object else (0.0, 1.0)

    norm = ImageNormalize(vmin=vmin, vmax=vmax, stretch=AsinhStretch(a=0.05), clip=True)
    cmap = matplotlib.colormaps["inferno"]

    marks_sig = json.dumps(marks_by_obs, sort_keys=True) if marks_by_obs else "auto"
    seq_hash = hashlib.sha256(
        f"tl_v2_{coord.ra.deg:.5f}_{coord.dec.deg:.5f}_{fov_arcmin:.1f}_{norm_det}_{alignment_mode}_{sampling_mode}_{isolate_moving_object}_{iso_rad:.1f}_{playback_speed:.2f}_{loop}_{marks_sig}_{len(aligned_arrays)}".encode()
    ).hexdigest()[:14]

    pil_gif_frames: list[Image.Image] = []
    for idx, (arr, meta) in enumerate(zip(aligned_arrays, frame_meta_list)):
        display_2d = np.flipud(arr)
        is_masked = np.isnan(display_2d)
        fill_v = vmin if isolate_moving_object else vmin
        rgba = (cmap(norm(np.nan_to_num(display_2d, nan=fill_v))) * 255).astype(np.uint8)
        # In Isolated mode, EVERY pixel outside the circular aperture is pure #000000 black
        rgba[is_masked] = [0, 0, 0, 255] if isolate_moving_object else [8, 10, 18, 255]

        frame_pil = Image.fromarray(rgba, mode="RGBA")
        frame_png_name = f"tl_frame_{seq_hash}_{idx:02d}.png"
        frame_pil.save(conn.CACHE_DIR / frame_png_name, format="PNG")
        meta["frame_png_url"] = f"/api/cache/{frame_png_name}"

        gif_size = 420
        gif_img = frame_pil.convert("RGB").resize((gif_size, gif_size), resample=Image.Resampling.NEAREST)
        if not isolate_moving_object:
            draw = ImageDraw.Draw(gif_img)
            scale_factor = gif_size / float(nx_out)
            rx = int(round(meta["target_px"]["x"] * scale_factor))
            ry = int(round(meta["target_px"]["y"] * scale_factor))
            draw.ellipse([rx - 10, ry - 10, rx + 10, ry + 10], outline=(0, 229, 255), width=1)

            draw.rectangle([0, 0, gif_size, 24], fill=(8, 12, 24))
            label_top = f"NASA SPHEREx | {meta['epoch_id']} | {meta['date_iso'][:10]} | D{norm_det} ({meta['wavelength_um']:.2f} um)"
            draw.text((8, 6), label_top, fill=(226, 232, 240))

            draw.rectangle([0, gif_size - 22, gif_size, gif_size], fill=(8, 12, 24))
            mode_tag = "FOLLOW OBJECT" if alignment_mode == "follow_object" else "FIXED SKY (WCS)"
            label_bot = f"RA {coord.ra.deg:.4f} Dec {coord.dec.deg:+.4f} | {mode_tag} | Frame {idx + 1}/{len(aligned_arrays)}"
            draw.text((8, gif_size - 17), label_bot, fill=(148, 163, 184))

        pil_gif_frames.append(gif_img)

    speed_clamped = max(0.25, min(float(playback_speed or 1.0), 8.0))
    frame_duration_ms = int(round(650.0 / speed_clamped))

    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", (target_name or f"RA{coord.ra.deg:.3f}_DEC{coord.dec.deg:+.3f}")).strip("_")
    iso_tag = f"_isolated_r{iso_rad:.1f}" if isolate_moving_object else ""
    gif_filename = f"timelapse_{slug}_D{norm_det}_{alignment_mode}{iso_tag}_{seq_hash}.gif"
    gif_path = conn.CACHE_DIR / gif_filename

    if pil_gif_frames:
        pil_gif_frames[0].save(
            gif_path,
            format="GIF",
            save_all=True,
            append_images=pil_gif_frames[1:],
            duration=frame_duration_ms,
            loop=0 if loop else 1,
            optimize=False,
        )

    can_animate = len(aligned_arrays) >= 2 and len(distinct_epochs_loaded) >= 2
    if len(distinct_epochs_loaded) < 2 and excluded_unmarked_count == 0:
        warnings_list.insert(
            0,
            f"Only {len(distinct_epochs_loaded)} SPHEREx survey epoch ({', '.join(sorted(distinct_epochs_loaded))}) is available for Detector D{norm_det}.",
        )

    total_disp_arcsec = 0.0
    baseline_days = 0.0
    est_motion_yr = 0.0
    initial_ra = frame_meta_list[0]["object_ra_deg"] if frame_meta_list else None
    initial_dec = frame_meta_list[0]["object_dec_deg"] if frame_meta_list else None
    final_ra = frame_meta_list[-1]["object_ra_deg"] if frame_meta_list else None
    final_dec = frame_meta_list[-1]["object_dec_deg"] if frame_meta_list else None
    if len(frame_meta_list) >= 2:
        c0 = SkyCoord(ra=frame_meta_list[0]["object_ra_deg"] * u.deg, dec=frame_meta_list[0]["object_dec_deg"] * u.deg)
        c1 = SkyCoord(ra=frame_meta_list[-1]["object_ra_deg"] * u.deg, dec=frame_meta_list[-1]["object_dec_deg"] * u.deg)
        total_disp_arcsec = round(float(c0.separation(c1).arcsec), 3)
        baseline_days = round(float(frame_meta_list[-1]["mjd"] - frame_meta_list[0]["mjd"]), 2)
        if baseline_days > 0.01:
            est_motion_yr = round(total_disp_arcsec / (baseline_days / 365.25), 3)

    download_name = f"SPHEREx_TimeLapse_{slug}_D{norm_det}_{alignment_mode}{iso_tag}.gif"

    return {
        "query_ra_deg": round(float(coord.ra.deg), 6),
        "query_dec_deg": round(float(coord.dec.deg), 6),
        "fov_arcmin": float(fov_arcmin),
        "detector": f"D{norm_det}",
        "available_detectors": [f"D{d}" for d in sorted(det_counts.keys())],
        "alignment_mode": alignment_mode,
        "sampling_mode": sampling_mode,
        "isolate_moving_object": isolate_moving_object,
        "isolation_radius_pix": iso_rad,
        "can_animate": can_animate,
        "total_frames": len(frame_meta_list),
        "total_sequence_frames": total_sequence_frames,
        "excluded_unmarked_frames": excluded_unmarked_count,
        "epochs_covered": sorted(distinct_epochs_loaded),
        "ordered_dates": [f["date_iso"] for f in frame_meta_list],
        "shape_ny_nx": [ny_out, nx_out],
        "pixel_scale_arcsec": round(float(first_scale), 3),
        "orientation": {"north": "up", "east": "left", "origin": "top_left"},
        "flux_unit": "MJy/sr",
        "display_scale": {
            "vmin": round(vmin, 5),
            "vmax": round(vmax, 5),
            "stretch": "asinh",
            "colormap": "inferno",
        },
        "initial_ra_deg": initial_ra,
        "initial_dec_deg": initial_dec,
        "final_ra_deg": final_ra,
        "final_dec_deg": final_dec,
        "angular_displacement_arcsec": total_disp_arcsec,
        "time_baseline_days": baseline_days,
        "estimated_motion_arcsec_per_yr": est_motion_yr,
        "motion_estimate_disclaimer": (
            "Estimate derived from manual object markings across available epochs; not confirmed proper motion or orbital motion."
            if marks_by_obs
            else None
        ),
        "frame_duration_ms": frame_duration_ms,
        "gif_url": f"/api/cache/{gif_filename}",
        "gif_download_url": f"/api/cache/{gif_filename}?download_name={download_name}",
        "download_filename": download_name,
        "scientific_warning": " ".join(warnings_list) if warnings_list else None,
        "frames": frame_meta_list,
    }
