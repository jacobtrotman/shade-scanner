# Shade Scanner: scan sunglasses from photos, view them in 3D, try them on

Runs entirely on your own device. No accounts, no APIs, no internet needed after the
first load: photo analysis, 3D model building and face tracking all happen locally.
Your camera feed and photos never leave your phone or computer, including the AI
that outlines the sunglasses when you tap them.

## On your phone (iPhone or Android)

Open **https://jacobtrotman.github.io/shade-scanner/** on your phone, then install it:

* **iPhone:** in Safari tap **Share** → **Add to Home Screen**.
* **Android:** in Chrome tap **Install** in the banner (or ⋮ menu → **Install app**).

It then opens full-screen from its icon and works offline: everything it needs is
stored on the phone the first time you open it. Use the phone's rear camera to
photograph the sunglasses, and the front camera to try them on.

## On a computer

You need **Python 3** (free from https://www.python.org/downloads/; on Windows
tick "Add python.exe to PATH" during install) and a modern browser
(Chrome or Edge recommended).

| Computer | Do this |
|----------|---------|
| Windows  | Double-click **`Start (Windows).bat`** |
| Mac      | Double-click **`Start (Mac).command`** (first time: right-click → Open) |
| Linux    | Run `./start-linux.sh` |

The app opens in your browser. Keep the small terminal window open while you use
it and close it to quit. (It runs a tiny web server reachable only from your own
computer, because browsers only allow camera access from `localhost`.)

## How to use

1. **Add glasses: from a shop listing (recommended, no photos needed)**
   * **On a computer:** paste the link to the sunglasses' product page and press **Import**.
     The app downloads the page and its product photos, picks the straight front view (and a
     side view for the arms, if there is one), and reads the sizes (e.g. `52□18 145`, or
     "Lens width 52 mm, Bridge 18 mm, Temple 145 mm"), the frame material and mirrored lenses.
     The real frame width is measured on the photo from the listed lens width, so the try-on
     is true to size. The download goes straight from your computer to the shop, like opening
     the page in a browser.
   * **On a phone:** phone browsers aren't allowed to read other shops' pages, and the app
     doesn't use an outside server to get around that, so copy and paste instead: in the shop's page,
     touch and hold the photo that shows the sunglasses from the front, tap **Copy**, then
     tap **📋 Paste** in the app. Paste (or type) the sizes the same way. You can also save
     the product photos and add them with "Or add saved product photos".
   * Each photo shows **Front** / **Arm** buttons if you want to choose differently.
   * Some shops block automatic downloads; if Import fails, the copy-and-paste route always works.
   * **Try a demo listing** shows the whole flow without a shop.
2. **Or use your own photos** (under "Or use your own photos")
   * Front photo (required): the sunglasses facing the camera, shot straight-on.
   * **Easiest and most accurate: a cut-out.** Most phones can lift an object out of a photo:
     * iPhone: open the photo in Photos, touch and hold the sunglasses, tap **Copy**,
       then tap **📋 Paste cut-out** in the app.
     * Samsung Galaxy: open the photo in Gallery, touch and hold the sunglasses, tap **Copy**,
       then **📋 Paste cut-out**.
     * Any PNG with a transparent background also works (open it as the front photo),
       and on a computer you can paste with Ctrl/⌘+V.
   * With a normal photo, the app finds the sunglasses automatically. If it picked the
     wrong thing, use the tools above the scan:
     * **✨ Select**: tap the sunglasses and an on-device AI outlines them. Tap again on any
       part it missed. Drag a box to keep only what's inside it.
     * **🖌 Paint / ⌫ Erase**: touch up the outline with your finger or mouse.
     * **◎ Lenses**: tap the middle of each lens if a lens was found in the wrong place.
     * **↶ Undo** and **Reset**.
   * Glasses photographed at an angle are turned level automatically.
   * Side photo (optional): one arm unfolded, from the side. Without it a matching arm is
     generated. The same tools work on it.
   * Check the overlay: orange = frame, blue = lenses.
   * Set the real frame width in mm (measure across the front) so the try-on is true to size.
   * "Make left and right sides match" (on by default) mirrors the frame so both sides are identical,
     which hides reflections and a slightly off-straight photo.
3. **3D model**: orbit and zoom, export as `.glb` (opens in Blender, Windows 3D Viewer and similar), or
   **Save to my pairs** to keep it for comparing later.
4. **Try on**: start your camera or open a selfie.
   * The glasses are scaled to your real face by measuring your iris (about 11.7 mm across in nearly all adults).
   * Your tracked 3D face hides the parts of the frame and arms that would be behind your head, the
     frame casts a soft shadow on your skin, and the lighting follows your room.
   * **Do they suit me?** shows your face width, eye spacing and face shape, how the frame
     compares, and style guidance. Click between saved pairs to compare them.
   * Save a snapshot to share or compare.

Try the built-in demo photos (Load demo photos / messy-desk demo) to see it work straight away.

## Tips for the best result
* Even, diffuse light; avoid harsh shadows and strong reflections on the lenses.
* Keep a margin of background around the glasses and fill most of the photo with them.
* For grey or silver frames on a white background, untick "Ignore shadows on the background".
* For try-on, face the camera for a second at the start so your face can be measured accurately.

## What's inside
* `index.html`, `style.css`, `js/`: the app (scanner, 3D builder, try-on, fit analysis)
* `vendor/three`: three.js 3D engine (MIT licence)
* `vendor/mediapipe/face_mesh`: Google MediaPipe Face Mesh model + WebAssembly runtime (Apache-2.0), bundled for offline use
* `vendor/mediapipe/tasks-vision`, `vendor/models/magic_touch.tflite`: Google MediaPipe interactive
  segmenter ("Magic Touch" model, Apache-2.0) for tap-to-select, run on the device; it is
  downloaded in the background after the first visit so it also works offline
* `launch.py`: the local launcher for computers (also downloads shop listings you paste; it only
  fetches public web addresses and only for this app)
* `manifest.webmanifest`, `sw.js`, `icons/`: make it installable and offline-capable (run `python3 tools/make_sw.py` after changing files)
