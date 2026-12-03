# Shade Scanner: scan sunglasses from photos, view them in 3D, try them on

Runs entirely on your own device. No accounts, no APIs, no internet needed after the
first load: photo analysis, 3D model building and face tracking all happen locally.
Your camera feed and photos never leave your phone or computer.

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

1. **Scan photos**
   * Front photo (required): the sunglasses lying flat, lenses facing the camera,
     shot straight-on. A plain light background works best, but the app also finds
     the glasses among other objects (phone, keys, a sheet of paper on a desk…).
   * Side photo (optional): one arm unfolded, from the side. Without it a matching arm is generated.
   * Check the overlay: orange = frame, blue = lenses. If it picked the wrong thing,
     **drag a box** around the sunglasses or **click the right object**. Click a lens to move its marker.
   * Set the real frame width in mm (measure across the front) so the try-on is true to size.
2. **3D model**: orbit and zoom, export as `.glb` (opens in Blender, Windows 3D Viewer and similar), or
   **Save to my pairs** to keep it for comparing later.
3. **Try on**: start your camera or open a selfie.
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
* `launch.py`: the local launcher for computers
* `manifest.webmanifest`, `sw.js`, `icons/`: make it installable and offline-capable (run `python3 tools/make_sw.py` after changing files)
