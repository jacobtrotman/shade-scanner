# Shade Scanner: try on any sunglasses

Paste a link to a pair of sunglasses from an online shop, or upload photos of them. Shade Scanner builds them in 3D,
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

   **Or upload photos** instead of a link: shop photos or your own, with one taken straight from
   the front on a plain background (plus a side view if you have one). Screenshots of a shop
   page work too: the app zooms in on the sunglasses. Shop photos often show the pair with its
   arms folded behind the lenses; the app leaves those out of the front (they are built as
   open arms instead), opens up the gap under the bridge, and puts the hinges where the folded
   arms join the frame. On a computer you can also drag photos onto the page or paste a copied
   photo. For a true size, type the numbers printed inside the
   arm (such as `52 18 145`) on the next page.
2. **Adjust:** turn the 3D model around, and change the width, curve or arm length if needed.
   **Curve** is how far the frame wraps around your face, from flat to a sports wraparound.
   A side-on photo of the whole pair lets the app measure it; otherwise it is estimated from the
   listing and the frame's shape, and a curve you set is remembered for similar pairs.
   Tell it whether the 3D pair looks right with 👍 or 👎. After a 👎 it shows the other ways
   it can read the photo; tap the one that looks closest. That teaches the scanner (see below).
   If the app picked the wrong photo, open "Use a different photo".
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

## Teaching the scanner

The scanner has a few ways of reading a photo: standard, thin metal or rimless, clear or faint
frames, ignoring shadows and background, and picking up faint parts. Each 👍 or 👎 is saved
with a short description of the photo (a list of numbers: how bright the background is, how
much the frame stands out, how thick the rim looks...). A new photo is then read the way that
worked best for the most similar photos you rated before. The ratings stay on your device.

**Training bench:** to rate lots of photos at once, open
**https://jacobtrotman.github.io/shade-scanner/trainer.html** (on a computer with the
launcher: http://127.0.0.1:8765/trainer.html). Drop in a folder of sunglasses photos. Each
one is scanned and built in 3D. Press **G** if it looks right, or **B** and then **1**–**4**
to pick the version that is right (**0** if none are, **U** to undo). The numbers at the top
show how often the standard scan was right and how often it is right with what it learned.
The bench is a separate page and is not linked from the app.

**Building it into the app for everyone:** what you rate on one device stays on that device.
To give every phone the same learning, on the bench tap **Download learning file**, then on
GitHub open the **shade-scanner** repository, choose **Add file → Upload files**, drop in
`learned.json` and commit. Phones pick it up the next time the app updates. To combine
ratings from several devices, use **Add a learning file** on the bench before downloading.

## What's inside
* `index.html`, `style.css`, `js/`: the app (listing reader, 3D builder, try-on, fit check)
* `trainer.html`, `bench.css`, `js/bench.js`: the training bench; `js/learn.js`: the learning;
  `learned.json`: the learning built into the app
* `vendor/three`: three.js 3D engine (MIT licence)
* `vendor/mediapipe/face_mesh`: Google MediaPipe Face Mesh model and runtime (Apache-2.0), bundled for offline use
* `launch.py`: the launcher for computers (also downloads the listings you paste; it only
  fetches public web addresses, and only for this app)
* `manifest.webmanifest`, `sw.js`, `icons/`: make it installable and work offline
  (run `python3 tools/make_sw.py` after changing files)
