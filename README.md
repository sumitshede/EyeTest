# Eye Test

A one page web app for the iPad. It shows one big letter, number or symbol, so a parent can check what a child can read from a distance.

This is a home check, not a medical test. The sizes are not calibrated to an eye chart or to a viewing distance.

## How to use

- Bottom bar: `ABC`, `123` or `Symbols` picks the set.
- Bottom two rows: tap a character to show it. The tapped key is not highlighted, so the child cannot read the answer off the keyboard.
- Right side: drag the slider up for bigger and down for smaller. `+` and `−` change the size in small steps. The number above is the height of the character in screen points.
- `Font` and `Background`: six quick colours or any custom colour.
- Symbols: circle, square, triangle, star, heart, plus, four arrows, and the letter E open to four sides. With the E the child can point to the open side instead of naming a letter.
- Set, character, size and colours are remembered on the device.

## Install on the iPad

1. Open the web address of the app in Safari.
2. Tap Share, then Add to Home Screen.
3. Open it from the Home Screen icon. It runs full screen and works without internet after the first open.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app: layout, styles and code |
| `sw.js` | Service worker for offline use |
| `manifest.webmanifest` | Name, icon and full screen setting |
| `icon-180.png`, `icon-512.png` | Home Screen icons |

## Change and test

- No build step. Edit `index.html` and reload.
- Test on a PC: run `python -m http.server 8000` in this folder and open `http://localhost:8000`. The service worker needs `localhost` or HTTPS, a `file:` address runs without offline support.
- After a change is published, the iPad shows it on the second open: the first open refreshes the offline copy in the background.
