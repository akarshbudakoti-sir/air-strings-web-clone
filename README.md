# CamStrings

### Air Strings — Web Clone

CamStrings is an unofficial, independent functional homage to [Sonic Deadhorse’s Sonic Strings](https://deadhorse.gumroad.com/l/usxtu), a TouchDesigner air-harp project. This is a web instrument, not a port of the `.toe`. The playing logic, visuals, and synthesized sounds were built from scratch; no TouchDesigner file, original recording, artwork, shaders, or branding is included. The CamStrings icon was supplied for this project.

**Play:** [CamStrings on GitHub Pages](https://akarshbudakoti-sir.github.io/air-strings-web-clone/)

## How to play

1. In current desktop Chrome or Edge, open the HTTPS page and click **Start Camera**. Give it permission when prompted. The first start downloads the local hand model and can take longer.
2. Show one or both hands against an uncluttered background. Use light in front of you and keep your fingertips within the mirrored stage. One hand makes four strings between adjacent fingers. Two hands also connect the five matching fingertip pairs.
3. Spread fingertips to raise tension and brighten the strings. Flick a fingertip across the string axis or rapidly relax a stretched string to pluck. Longer strings play lower notes. A cooldown and motion hysteresis keep one gesture from retriggering continuously.
4. To set a fixed string, pinch thumb and index on both hands, pull your hands apart, and release while they’re both still visible. Swipe a fingertip across that line to pluck it. Up to six placed strings stay until **Panic** or a session reset.
5. Use **Settings** for sensitivity, continuous pitch or C major pentatonic, volume, camera preview, skeleton landmarks, reduced motion, and the maximum number of hands. **Mute** turns sound off but keeps the stage playing. **Panic** clears the strings, sparks, and ringing audio. **Stop Camera** releases the webcam. If sound was suspended after switching tabs, tap **Enable Audio** to resume it.

### Install as an app

On Chrome/Edge desktop use the Install app option in the address bar or menu. On compatible mobile browsers use Install app or Add to Home Screen. On iOS, if experimenting in Safari, use Share → Add to Home Screen; camera and audio may be more limited than on desktop. The application cache uses the current version of the app shell. The camera model and WebAssembly are cached on an online visit when the service worker already controls the page; start the camera once after that before relying on offline use. Private mode, disk pressure, or storage quotas can evict or prevent these caches.

## Local setup and checks

Node.js 22.13+ and pnpm (version pinned in `package.json`):

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by Vite. `localhost` is a secure context for camera access. To test from a phone on your network, use a trusted HTTPS URL; an ordinary HTTP LAN address won’t have webcam access.

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
pnpm preview
```

For an optional ten-minute soak that exercises the real tracker with Chromium's virtual camera:

```sh
CAMSTRINGS_SOAK=1 pnpm test:e2e --project=chromium-soak
# Optional: supply your own Y4M video of hands to exercise real hand detection.
CAMSTRINGS_SOAK=1 CAMSTRINGS_FAKE_VIDEO=/absolute/path/to/hands.y4m pnpm test:e2e --project=chromium-soak
```

The build script fetches the versioned MediaPipe model if missing, checks its SHA-256, and copies the pinned npm WASM runtime. No API key, billing account, or backend is required. These downloads happen at build time, not from a third-party endpoint in the hosted app. Vite emits `dist/` with relative URLs so it works at a GitHub Pages project path or the root of a static HTTPS host. Serve `.wasm` as `application/wasm` when configuring your own host.

## Architecture

| Part            | Role                                                                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`     | Deterministic geometry, aspect-correct lengths, tension, flick/release and cooldown rules, anchoring, bounded pitch mapping                                                         |
| `src/tracking/` | MediaPipe 21-landmark frames, stable handedness and spatial identities, mirrored cover-crop transform, classic camera-frame worker with one frame in flight and an on-page fallback |
| `src/audio/`    | Short, per-pluck oscillator voices with a faint synthesized reverb, master gain and compressor, gesture-gated audio, bounded polyphony                                              |
| `src/render/`   | Canvas 2D glow, fingertip halos and skeleton, vibrating curves, bounded sparks, adaptive detail and reduced-motion rendering                                                        |
| `src/main.ts`   | Camera lifecycle, resize and visibility, keyboard-accessible controls, saved settings                                                                                               |
| `scripts/`      | Local vision asset preparation and build-versioned service worker                                                                                                                   |
| `tests/`        | Vitest unit tests and Playwright with deterministic test-only landmarks and a virtual webcam smoke check                                                                            |

The animation loop aims for display refresh rate, independently of tracking (tracking is capped near 28 Hz in the worker, 18 Hz in the main-thread fallback, and may be slower on budget devices). When a tab is hidden, frame processing and audio pause. The webcam stays allocated until Stop Camera, navigation away, or the device is removed. Camera output may be noisy in low light, with occlusion, or when two hands overlap.

## Deployment

On GitHub, choose **Settings → Pages → Source → GitHub Actions**. The `CI` workflow checks lint, formatting, types, unit tests, build and browser tests. The `Deploy to GitHub Pages` workflow deploys a passing CI commit from `main`. It can also be run manually from `main` through the Actions tab. For any other static HTTPS host, deploy only the contents of `dist/`; no server-side rendering or backend is needed.

For a local copy with no connected GitHub access, use `gh auth login`, then:

```sh
gh auth refresh -h github.com -s repo,workflow
git branch -M main
gh repo create air-strings-web-clone --public --source=. --remote=origin --push
OWNER=$(gh api user --jq .login)
gh api --method POST "repos/$OWNER/air-strings-web-clone/pages" -f build_type=workflow
# Optional manual deployment from main:
gh workflow run deploy.yml --ref main
# After CI and Pages are green:
gh release create v0.1.0 --target main --title "CamStrings v0.1.0" --generate-notes
```

If the Pages site already exists, configure its Source in Settings instead of creating it again. If a remote with this name already exists, inspect it before pushing so you do not overwrite an unrelated project.

## Privacy

Camera input is requested only by **Start Camera**. No microphone permission is requested. Frames are copied to a local browser worker (or processed on the page when a worker cannot run); neither frames nor landmarks are uploaded, written to storage, or recorded. The static host receives ordinary asset requests only. There is no backend, telemetry library, or external CDN at runtime. Your browser stores preferences in `localStorage`, and may cache the application and model locally for offline use.

## Known differences and browser limitations

- This is a functional homage, not a pixel-for-pixel TouchDesigner port. Glow, spark trails, scale options, and timbre come from new Canvas 2D and Web Audio implementations.
- Landmarks are projected in the camera image plane, not a calibrated room-scale 3D space. Placed strings are screen-fixed and reset on changes to stage geometry; exact visual alignment depends on camera framing.
- Current desktop Chrome and Edge are the primary targets. Safari/iOS camera and audio policies can require fresh gestures; the browser may fall back to slower on-page tracking, and installed mode and offline caching vary. Firefox is not a release target and may lack install support or have MediaPipe/WebGL compatibility issues. There is no native APK.
- Performance depends on the webcam, lighting, CPU and browser. Lower visual detail, reduced motion, or one-hand mode can help; 60 FPS is a rendering target, not a guarantee.

## License and attribution

Original project code: [MIT](LICENSE). Google’s [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) runtime is distributed under Apache-2.0; see [third-party notices](public/THIRD-PARTY-NOTICES.txt). Sonic Deadhorse is credited as inspiration, not affiliated with or endorsing this implementation.
