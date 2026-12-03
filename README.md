# Shade Scanner: try on any sunglasses

Paste a link to a pair of sunglasses from an online shop. Shade Scanner builds them in 3D,
true to size, and lets you try them on with your camera, with a check of whether they suit
your face. No accounts and no AI services: the 3D building and face tracking run on your device,
and your camera feed and photos never leave it.

## On your phone

Open **https://jacobtrotman.github.io/shade-scanner/**, then add it to your home screen:

* **iPhone:** in Safari tap **Share** → **Add to Home Screen**.
* **Android:** tap **Install** in the banner (or ⋮ menu → **Install app**). You can then also
  share a shop's page straight to Shade Scanner from the browser's Share menu.

## On a computer

You need **Python 3** (free from https://www.python.org/downloads/; on Windows tick
"Add python.exe to PATH" during install) and a modern browser (Chrome or Edge recommended).

| Computer | Do this |
|----------|---------|
| Windows  | Double-click **`Start (Windows).bat`** |
| Mac      | Double-click **`Start (Mac).command`** (first time: right-click → Open) |
| Linux    | Run `./start-linux.sh` |

The app opens in your browser. Keep the small terminal window open while you use it.

## How it works

1. **Link:** paste the link to the sunglasses' product page and tap the arrow.
   The app reads the listing, picks the photo that shows the sunglasses straight from the
   front (and a side view for the arms, if there is one), and reads the sizes, such as
   `52□18 145` (lens width, bridge, arm length). The real frame width is measured on the
   photo from the listed lens width, so they appear at their true size.
2. **Adjust:** turn the 3D model around, and change the width or arm length if needed.
   If the app picked the wrong photo, tap "Doesn't look right? Pick another photo".
3. **Try on:** use your camera or a selfie. Your face is measured (from your iris, which is
   about 11.7 mm across in nearly everyone) and the fit is checked: width, eye position,
   face shape and proportion. Save a picture to share or compare.

**How the listing is read:** on a computer, the app's launcher downloads the page and its
photos straight from the shop, like a browser. On a phone, browsers don't let one site read
another shop's pages, so the page and its photos go through a free public relay
(allorigins.win, corsproxy.io or codetabs.com). The relay only sees the product link and the
photo addresses. Some shops block automatic reading; then try the same pair on another
shop's site, or choose the shop's product photo from your phone instead.

No link handy? Tap **Try an example** on the first page.

## What's inside
* `index.html`, `style.css`, `js/`: the app (listing reader, 3D builder, try-on, fit check)
* `vendor/three`: three.js 3D engine (MIT licence)
* `vendor/mediapipe/face_mesh`: Google MediaPipe Face Mesh model and runtime (Apache-2.0), bundled for offline use
* `launch.py`: the launcher for computers (also downloads the listings you paste; it only
  fetches public web addresses, and only for this app)
* `manifest.webmanifest`, `sw.js`, `icons/`: make it installable and work offline
  (run `python3 tools/make_sw.py` after changing files)
