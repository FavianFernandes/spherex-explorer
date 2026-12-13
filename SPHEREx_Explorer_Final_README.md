<div align="center">

# 🌌 SPHEREx Explorer

### *Explore the infrared sky. Discover what moves.*

**A web-based astronomical exploration and discovery platform built on NASA's SPHEREx all-sky infrared survey — bringing multi-epoch imaging, 102-band spectral exploration, and moving-object investigation into one interactive workspace.**

[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite)](https://vite.dev/)
[![Astropy](https://img.shields.io/badge/Powered%20by-Astropy-blue)](https://www.astropy.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[Overview](#-overview) · [Features](#-features) · [Architecture](#-repository-architecture) · [Installation](#-getting-started) · [API](#-api-overview) · [Data](#-data-sources--acknowledgements)

</div>

---

## 🌌 Overview

**SPHEREx Explorer** is a web-based astronomical exploration and scientific analysis platform designed around observations from NASA's SPHEREx mission. It brings astronomical images, spectral measurements, multi-epoch comparisons, and image-processing workflows into one interactive workspace.

SPHEREx — the *Spectro-Photometer for the History of the Universe, Epoch of Reionization and Ices Explorer* — surveys the entire sky in **102 near-infrared spectral bands spanning approximately 0.75–5.0 μm**. Repeated observations make it possible to investigate changes in the sky over time, while the spectral information provides additional context about astronomical sources.

Rather than limiting users to static sky images, SPHEREx Explorer is designed to help them:

- Search for observations by celestial coordinates or target name.
- Explore infrared image cutouts and observation epochs.
- Inspect spectral information across wavelength channels.
- Compare observations collected at different times.
- Investigate possible transients, variables, and moving sources.
- Combine compatible images and visualize time sequences.
- Add external catalogue context to an observation.
- Share an investigation state through a link.

The application follows a frontend–backend architecture:

- **Frontend:** React, TypeScript, and Vite provide the interactive exploration interface.
- **Backend:** FastAPI handles archive access, astronomical processing, and API responses.
- **Scientific libraries:** Astropy, Astroquery, Photutils, Reproject, NumPy, and related tools support astronomical data handling and analysis.
- **External data services:** NASA/IPAC IRSA and supported catalogue services provide observations and reference data.

> **Scientific transparency:** A feature being available in the interface does not by itself establish that every output is a validated scientific measurement. In particular, the supplied project documentation notes that the current spectral extraction combines direct FITS measurements with model-derived values for some channels. See [Spectral Analysis](#-102-band-spectral-analysis) for this limitation.

---

## ✨ Features

### 🔭 1. Coordinate-Based Target Search

Explore a region of the sky using:

- Right Ascension (RA)
- Declination (Dec)
- Adjustable Field of View (FOV)
- A supported target name, where name resolution is available

The backend searches the configured astronomical archive for observations covering the requested region. Results depend on archive coverage and service availability.

### 🖼️ 2. Interactive Astronomical Image Viewer

Inspect retrieved observations in an interactive image workspace.

Documented viewer workflows include:

- Zooming and panning.
- Resetting the viewing area.
- Selecting a source within an image.
- Reading selected sky coordinates.
- Inspecting observation dates and detector information.
- Working with supported detector arrays (D1–D6).

The backend prepares image cutouts and associated metadata for the frontend. Raw FITS files are processed server-side rather than sent directly to the browser.

### 🌈 3. 102-Band Spectral Analysis

Explore how a source's measured flux or intensity varies across the SPHEREx wavelength channels.

**Individual spectrum**
- Plot available flux measurements against wavelength.
- Inspect individual LVF channel values interactively.

**Multi-epoch comparison**
- Compare spectra from observations taken at different epochs.
- Examine changes in the measured spectral values.

**Difference spectrum**

The difference between two observations is represented as:

\[
\Delta F(\lambda)=F_{\mathrm{later}}(\lambda)-F_{\mathrm{earlier}}(\lambda)
\]

Positive values indicate an increase in the compared measurement; negative values indicate a decrease.

> **Scientific limitation:** The supplied project documentation states that the current extraction implementation combines direct FITS measurements with model-derived values for some channels. Therefore, do not interpret all 102 channels as independently measured until the extraction pipeline and channel provenance have been validated. Treat displayed results according to their actual measurement or modelling method.

### 🎞️ 4. Time-Lapse Sky Monitor

Turn compatible observations of the same sky region into an aligned chronological sequence.

Two viewing modes are described:

- **Fixed-Sky mode:** Keep the same sky coordinates fixed while sources move relative to the field.
- **Follow-Object mode:** Recenter the sequence on a selected source to inspect its surrounding field over time.

The time-lapse workflow includes playback controls, frame navigation, observation dates, playback speed, and GIF export. The backend renders the GIF.

The usefulness of a time-lapse depends on the available observation epochs, image alignment, and consistent display scaling.

### ➕➖ 5. Difference Imaging

Compare observations of the same region taken at different times.

The documented processing workflow reprojects compatible images onto a common World Coordinate System (WCS) grid before subtracting the earlier image from the later image.

Difference imaging can help investigate:

- Brightness variations.
- Transient sources.
- Possible moving objects.
- Changes between observation epochs.

The analysis reports candidate detections with significance information and residual type (positive or negative). Gaia cross-match status can provide additional context; a candidate should not automatically be treated as a confirmed discovery.

Results depend on compatible inputs, image quality, alignment, background behaviour, and processing settings.

### 📦 6. Variance-Weighted Image Stacking

Combine compatible observations using inverse-variance weighting.

The stacking workflow is intended to improve signal-to-noise ratio (SNR) and make faint structures easier to investigate. The documented outputs include measured SNR improvement compared with the theoretical \(\sqrt{N}\) expectation, background RMS, and time-span information.

Actual improvement depends on the quality and compatibility of the input observations.

### 🎯 7. Moving-Object Tracking and Isolation

Select a source in an image and investigate its position across available epochs.

The documented workflow includes:

1. Sub-pixel centroid measurement.
2. Conversion of image position to celestial coordinates.
3. Per-epoch position measurements.
4. Angular displacement and proper-motion-rate estimates.
5. Position uncertainties.
6. Background-erased cutout sequences to help isolate a moving source from its field.

These measurements are useful for investigating candidate motion. They do not, by themselves, establish an object's identity or physical nature.

### 📈 8. Lightcurves

Extract flux-versus-time information for a selected source across the available observation timeline. The resulting lightcurve can help investigate possible variability.

Interpretation depends on the photometry method, observation coverage, and measurement uncertainties.

### 🗺️ 9. Multi-Mission Catalogue Overlays

Bring external catalogue context into the selected field of view.

| Catalogue / service | Role |
|---|---|
| **Gaia DR3** | Astrometry, parallax, and proper motion. Positions can be propagated to the SPHEREx observation epoch. |
| **AllWISE / unWISE** | Historical infrared source information and image context. |
| **CSA NEOSSat via CADC** | Access to relevant observations from Canada's near-Earth-object surveillance satellite, where available. |

Catalogue coverage and service availability vary. A missing overlay does not necessarily indicate an application error.

### ⚡ 10. Asynchronous Science Jobs

Long-running operations such as stacking, time-lapse generation, and spectral analysis can run as background jobs.

The documented job workflow supports status polling and cancellation so that longer analyses do not need to block the interface.

### 🔗 11. Shareable Investigations

A shareable investigation URL can preserve the state of an exploration, including:

- Target coordinates.
- Field of View.
- Detector selection.
- Observation epochs.
- Catalogue overlay settings.
- Alignment mode and playback speed.
- Active analysis view.

The documented share route uses `/d/:share_id`, allowing another user to reopen the saved investigation state.

---

## 🧭 Typical User Workflow

```mermaid
flowchart TD
    A([Open SPHEREx Explorer]) --> B[Choose a target or enter RA / Dec]
    B --> C[Search available IRSA observations]
    C --> D[Retrieve and process astronomical data]
    D --> E[Explore images in the viewer]
    E --> F[Select an object]
    F --> G[Inspect spectrum and photometry]
    G --> H{Choose an analysis}
    H --> I[Compare observation epochs]
    H --> J[Difference imaging]
    H --> K[Variance-weighted stacking]
    H --> L[Track or isolate a moving source]
    I --> M[Review changes over time]
    J --> M
    K --> M
    L --> M
    M --> N[Create a shareable investigation]
```

Example targets for exploration include WISE 0855−0714, Barnard's Star, Epsilon Indi Ba/Bb, RW Aurigae, and R Draconis. Their availability depends on the configured archive data and current application build.

---

## 🏗️ Repository Architecture

The project separates the interactive web application from archive access and scientific processing.

```text
spherex-explorer/
├── backend/                         # FastAPI scientific processing engine
│   ├── app/
│   │   ├── main.py                  # API routes and request/response models
│   │   ├── spherex_connector.py     # IRSA, FITS, WCS, Gaia, WISE and NEOSSat access
│   │   └── science_engine.py        # Photometry, spectra, stacking, tracking,
│   │                                # difference imaging and GIF rendering
│   ├── frontend_fixtures/           # Scientific calibration benchmarks
│   ├── test_backend_e2e.py          # Backend end-to-end integration tests
│   └── requirements.txt             # Python dependencies
│
├── frontend/                        # React + TypeScript + Vite application
│   ├── src/
│   │   ├── features/                # Search, viewers, spectra, time-lapse,
│   │   │                            # difference imaging and tracking UI
│   │   ├── api/                     # API hooks and typed client
│   │   └── components/              # Layout, navigation and UI primitives
│   └── package.json                 # Frontend dependencies and scripts
│
└── openapi.json                     # OpenAPI schema
```

This is the documented high-level structure. Check the repository itself for the current complete file listing.

### Engineering principles

- **Server-side FITS processing:** The backend prepares cutouts and results; the browser receives rendered images and structured data rather than raw FITS files.
- **Collection-driven archive queries:** Archive queries are designed to accommodate new data releases as they become available.
- **Shared API contract:** The backend OpenAPI schema is the reference for frontend API types.
- **Resilient external access:** External calls use timeouts, retries, and caching as configured by the application.
- **Science regression checks:** The `frontend_fixtures/` directory contains calibration benchmarks for predefined targets to help detect changes in expected photometry.

### System architecture

```mermaid
flowchart TB
    U[User]
    subgraph FRONTEND[Frontend - React, TypeScript and Vite]
        UI[Interactive User Interface]
        VIEW[Image Viewer and Visualizations]
        STATE[Investigation State and Controls]
    end
    subgraph BACKEND[Backend - FastAPI]
        API[REST API Routes]
        CONNECTOR[Astronomical Data Connector]
        ENGINE[Scientific Processing Engine]
    end
    subgraph SOURCES[External Data Services]
        IRSA[NASA/IPAC IRSA]
        GAIA[Gaia DR3]
        WISE[AllWISE / unWISE]
        NEOSSAT[NEOSSat via CADC]
    end
    U --> UI
    UI --> VIEW
    UI --> STATE
    UI <-->|HTTP API requests and responses| API
    API --> CONNECTOR
    API --> ENGINE
    CONNECTOR <--> IRSA
    CONNECTOR <--> GAIA
    CONNECTOR <--> WISE
    CONNECTOR <--> NEOSSAT
    CONNECTOR --> ENGINE
    ENGINE --> API
```

### Main backend modules

| Module | Responsibility |
|---|---|
| `main.py` | FastAPI application, API routes, request and response handling |
| `spherex_connector.py` | Archive queries, coordinate handling, FITS cutouts, WCS operations, and catalogue access |
| `science_engine.py` | Centroiding, photometry, spectral processing, stacking, difference imaging, tracking, and time-lapse rendering |

### Frontend responsibilities

The frontend provides the search workspace, image viewer, spectral plots, time-lapse controls, analysis views, and investigation-state management. It communicates with the backend through HTTP API requests.

---

## 🧰 Technology Stack

The following technologies are identified in the project documentation. Exact installed versions are defined by the repository's dependency manifests.

### Backend

| Technology | Role |
|---|---|
| Python 3.11+ | Core backend language |
| FastAPI | REST API framework |
| Uvicorn | ASGI development server |
| Astropy | Astronomical coordinates, FITS, and WCS operations |
| Astroquery | Astronomical archive access |
| PyVO | Virtual Observatory data access |
| NumPy | Numerical computation |
| SciPy | Scientific processing |
| Photutils | Astronomical source analysis and photometry |
| Reproject | Astronomical image alignment |
| Matplotlib | Scientific visualization |

### Frontend

| Technology | Role |
|---|---|
| React 18 | User interface |
| TypeScript 5.9 | Typed frontend development |
| Vite 8 | Development server and build tooling |
| Plotly | Interactive scientific plots |
| Tailwind CSS 4 | Styling |
| Framer Motion | Interface animations |
| React Query | API data fetching and caching |
| MSW | API mocking for development and tests |

---

## 🚀 Getting Started

These instructions describe a local Windows development setup using Visual Studio Code and PowerShell.

### Prerequisites

| Software | Version | Purpose |
|---|---:|---|
| Python | 3.11 or newer | Backend runtime |
| Node.js | 22.12+ or 24 | Frontend runtime (Vite 8 compatibility) |
| npm | Included with Node.js | Frontend package management |
| Visual Studio Code | Latest stable | Development environment |
| Git | Optional | Clone the repository |

An internet connection is required for installing dependencies and accessing remote astronomical archives.

### Step 1 — Download the project

**Option A: Download ZIP**

1. Open the project repository: [SPHEREx Explorer on GitHub](https://github.com/FavianFernandes/spherex-explorer).
2. Select **Code → Download ZIP**.
3. Extract the downloaded archive.
4. Open the extracted project folder.

**Option B: Clone using Git**

Open PowerShell and run:

```powershell
git clone https://github.com/FavianFernandes/spherex-explorer.git
```

### Step 2 — Open the project in VS Code

1. Launch Visual Studio Code.
2. Select **File → Open Folder**.
3. Choose the extracted `spherex-explorer` folder.
4. Open the integrated terminal using **Terminal → New Terminal**.

The expected high-level structure is:

```text
spherex-explorer/
├── backend/
│   ├── app/
│   └── requirements.txt
├── frontend/
│   ├── src/
│   └── package.json
└── README.md
```

This is a simplified orientation, not a complete file listing.

### Step 3 — Configure and start the backend

Open the first VS Code terminal.

Check that Python is installed:

```powershell
py --version
```

Navigate to the backend directory:

```powershell
cd backend
```

Create a virtual environment:

```powershell
py -m venv .venv
```

Upgrade pip and install the dependencies:

```powershell
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Start the FastAPI server:

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

If startup succeeds, the backend will be available at:

- **Backend:** http://127.0.0.1:8000
- **Interactive API documentation:** http://127.0.0.1:8000/docs

Keep this terminal open while using the application.

### Step 4 — Install and start the frontend

Open a **second terminal** in VS Code. From the project root, navigate to the frontend directory:

```powershell
cd frontend
```

Install the frontend dependencies:

```powershell
npm install
```

Start the Vite development server:

```powershell
npm run dev
```

Wait for Vite to display its local development URL. The expected URL is:

```text
http://localhost:5173/
```

Keep this terminal open as well.

### Step 5 — Open the application

Open your browser and navigate to:

**http://localhost:5173**

The frontend should now be running locally and communicating with the backend.

### Quick startup checklist

- [ ] Python 3.11+ installed
- [ ] Node.js 22.12+ or 24 installed
- [ ] Repository downloaded or cloned
- [ ] Project opened in VS Code
- [ ] Backend virtual environment created
- [ ] Backend dependencies installed
- [ ] Backend running on port 8000
- [ ] Frontend dependencies installed
- [ ] Frontend running on port 5173
- [ ] Application opened in the browser

> If the backend entry point or frontend port differs in your local checkout, follow the actual repository configuration.

---

## 🔬 Exploring the Application

Once both services are running:

1. Select **WISE 0855−0714** from the predefined targets, if it is available in the current build.
2. Open the **6-Month Time-Lapse & GIF** view and play the available sequence.
3. Explore the **102-Band Spectral Analysis** view, including comparison and difference plots.
4. Try **Difference Imaging** and **Variance-Weighted Stacking**.
5. Inspect the **Gaia DR3** and **AllWISE** catalogue overlays.
6. Select a source and investigate its photometry or motion across available epochs.
7. Generate a share link and open it in another browser session.

Most archive-dependent features require an active internet connection. Actual results depend on archive coverage, network availability, compatible observations, and the current implementation.

---

## 🔌 API Overview

The backend exposes HTTP endpoints through FastAPI.

When the backend is running, open:

**http://127.0.0.1:8000/docs**

The interactive Swagger UI allows developers to inspect routes, review request and response schemas, submit supported API requests, and examine returned data.

The documented API surface (v2.4.0) includes:

| Endpoint | Purpose |
|---|---|
| `POST /api/search` | Search IRSA for SPHEREx epochs covering RA/Dec and organize results for the timeline |
| `GET /api/preview` | Return a rendered image cutout |
| `GET /api/preview/metadata` | Return WCS and pixel metadata |
| `POST /api/objects/identify` | Identify a selected source and return centroid, coordinates, flux, S/N, and LVF wavelength information |
| `GET /api/objects/{object_id}` | Retrieve an identified source |
| `POST /api/objects/track` | Return per-epoch positions, angular displacement, and proper-motion-rate information |
| `POST /api/objects/lightcurve` | Extract flux versus time |
| `POST /api/objects/isolate` | Return a background-erased moving-object cutout sequence |
| `POST /api/spectra/compare` | Compare spectra across epochs and calculate per-channel difference values |
| `POST /api/images/difference` | Perform WCS-aligned image subtraction and return candidate significance and Gaia cross-match information |
| `POST /api/images/stack` | Perform variance-weighted image stacking and report SNR improvement |
| `POST /api/images/timelapse` | Generate an aligned frame sequence and GIF |
| `POST /api/overlays` | Retrieve and project Gaia DR3, AllWISE, and NEOSSat overlays |
| `POST /api/share` | Create a shareable investigation |
| `GET /api/share/{share_id}` | Restore a shared investigation |
| `POST /api/jobs` | Start an asynchronous analysis job |
| `GET /api/jobs/{job_id}` | Retrieve job status |
| `POST /api/jobs/{job_id}/cancel` | Cancel a running job |
| `GET /api/targets` | List curated science targets |
| `GET /api/health` | Check backend health |

The live `/docs` page is the authoritative reference for the routes and payload schemas in the running checkout.

Coordinates are documented as accepting decimal degrees, sexagesimal strings (for example, `08h55m10.831s`, `-07d14m42.53s`), or a target name where name resolution is supported.

---

## 🎯 Curated Science Targets

The project documentation identifies the following targets for demonstrating different investigation workflows:

| Target | Class | Demonstration |
|---|---|---|
| **WISE 0855−0714** | Y dwarf | Proper-motion investigation across epochs |
| **Barnard's Star** | High-proper-motion star | Astrometric comparison and Gaia cross-match |
| **Epsilon Indi Ba/Bb** | Brown-dwarf binary | Faint-source detection and spectral extraction |
| **RW Aurigae** | Variable star | Epoch-to-epoch spectral variability |
| **R Draconis** | Mira variable | Long-baseline flux changes in difference mode |

These are example targets, not a guarantee that every target has usable observations in every archive release or local configuration.

---

## 🌐 Data Sources & Acknowledgements

| Archive / service | Role |
|---|---|
| [NASA/IPAC Infrared Science Archive (IRSA) — SPHEREx](https://irsa.ipac.caltech.edu/Missions/spherex.html) | Primary SPHEREx science data |
| [ESA Gaia DR3](https://gea.esac.esa.int/archive) | Astrometry, parallax, and proper motion |
| [NASA AllWISE / unWISE](https://irsa.ipac.caltech.edu/data/WISE/) | Historical mid-infrared context |
| [CSA NEOSSat via CADC](https://www.cadc-ccda.hia-iha.nrc-cnrc.gc.ca/en/neossat/) | NEOSSat data access where available |

External services may change, impose access limits, or have incomplete coverage. Data availability is determined by the relevant archive and observation footprint.

### SPHEREx acknowledgement

This publication makes use of data products from the Spectro-Photometer for the History of the Universe, Epoch of Reionization and Ices Explorer (SPHEREx), a joint project of the Jet Propulsion Laboratory and the California Institute of Technology, funded by the National Aeronautics and Space Administration.

Documented data product DOIs:

- `10.26131/IRSA678` — DR1 images
- `10.26131/IRSA679` — All-Sky Cube
- `10.26131/IRSA662` — QR3

---

## 🧪 Running the Tests

### Backend end-to-end tests

From the project root:

```powershell
cd backend
.\.venv\Scripts\python.exe test_backend_e2e.py
```

The documented backend end-to-end suite exercises integration workflows and may contact live archives. Ensure the required services and network access are available.

### Frontend tests

From the project root:

```powershell
cd frontend
npm test
```

Use the scripts defined in `frontend/package.json` if the test command differs in your checkout.

---

## ⚠️ Troubleshooting

| Problem | Possible solution |
|---|---|
| `python` or `py` is not recognized | Install Python 3.11+ and enable the PATH option. Reopen PowerShell. |
| `npm` is not recognized | Install Node.js 22.12+ or 24, then reopen the terminal. |
| `uvicorn` is not recognized | Use the full virtual-environment Python command shown in Step 3. |
| `localhost:5173` does not open | Check the frontend terminal for Vite errors and confirm the server is running. |
| API connection fails | Confirm the backend is still running at `127.0.0.1:8000`. |
| PowerShell blocks virtual-environment activation | Activation is not required when calling `.\.venv\Scripts\python.exe` directly. |
| Dependency installation fails | Check Python and Node.js versions, internet connectivity, and the relevant install output. |
| No astronomical observations appear | Check the target coordinates, archive coverage, network connection, and backend logs. |
| Catalogue overlays are empty | The catalogue may not contain matching sources, or its service may be unavailable. |
| Image comparison fails | Confirm compatible observations are available and inspect the backend error response. |
| First request is slow | Initial archive downloads may take time; subsequent requests may benefit from configured caching. |

### Runtime notes

- Keep both development terminals running while using the website.
- The frontend and backend are separate services.
- Archive-dependent features require network connectivity.
- An empty observation result does not necessarily mean the application is broken; the selected region may not have matching data.
- Do not treat demonstration or model-derived values as validated scientific measurements without checking their provenance.

---

## 🔭 Future Development Possibilities

Potential directions for continued development include:

- More advanced spectral inspection and validation tools.
- Improved multi-epoch comparison workflows.
- Faster image rendering and data caching.
- Expanded catalogue integrations.
- More robust moving-object identification.
- Exportable scientific reports and investigation metadata.
- Improved accessibility and responsive layouts.
- Reproducible analysis workflows with processing provenance.
- Deployment-ready configuration and automated testing.

These are **future development possibilities**, not claims that the capabilities are already implemented.

---

## 🤝 Contributing

Contributions and improvements are welcome.

A suggested workflow:

1. Fork the repository.
2. Create a feature branch.
3. Make a focused change.
4. Test the relevant frontend or backend functionality.
5. Submit a pull request describing the change.

For scientific processing changes, include the input assumptions, processing method, and validation approach wherever possible.

---

## 👥 Team

| Member | Role |
|---|---|
| [Favian Fernandes](https://github.com/FavianFernandes) | Backend, data pipeline, and scientific processing |
| [Abhishek](https://github.com/Abhishek-ias) | Frontend, UX, and visualization |

---

## 📄 License

The project documentation identifies the project as MIT-licensed. See the repository's [`LICENSE`](LICENSE) file for the applicable license text.

---

<div align="center">

### ✦ Explore Beyond the Image

**From coordinates to observations. From spectra to discovery.**

*If it moves between the epochs, investigate it.* 🔭

</div>
