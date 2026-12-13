# Eye Test

A web app for the iPad to check at home, every day, how small a character a child can read, and to follow that over time.

This is a home check, not a medical test. It does not replace the eye doctor.

## Screens

| Screen | What it does |
|---|---|
| Daily test | The app picks random characters and sizes. The parent only taps Right or Wrong. Ends with the smallest size read per eye. |
| Free mode | The parent picks the character (two rows of keys), the size (slider on the right) and the colours, and can score each showing. Distance and spectacles are taken from the Daily test setup and shown in a line above the keys. |
| History | Trend chart per eye, list of all tests, Copy all history, Copy last 30 days, Restore from text. |
| Guide | The daily routine, how to read the result, when to see the eye doctor. |
| Settings | Name of the child (optional), screen size, erase all results, copy or delete unreadable results. |

## Daily test

Setup, remembered for the next day:

- Eyes: Right, Left, Both. They are tested in this order.
- Spectacles: on or off.
- Characters: Letters, Numbers or E directions.
- Distance from the screen to the eyes: buttons for 1 to 6 m, and Other for any distance from 1 to 10 m in steps of 0.5 m.

What the screen can show per distance (iPad landscape, the range line in the setup says it for the iPad in hand):

| Distance | Sizes |
|---|---|
| 1 m | 6/120 to 6/6 |
| 2 m and 3 m | 6/120 to 6/3 |
| 4 m | 6/95 to 6/3 |
| 5 m and 6 m | 6/75 to 6/3 |

A longer distance gives no smaller size, the app stops at 6/3. It draws the small sizes with more screen points, so they look sharper, and 6 m is the distance of an eye chart. The price is a smaller biggest size: an eye that cannot read it gets No result instead of a number.

The rule (`js/staircase.js`):

1. It starts near 6/60. One showing per size, two sizes smaller after each right answer.
2. The first wrong answer goes one size bigger. From there each size gets several showings.
3. Letters and numbers: 2 right pass a size, 2 wrong fail it. E directions: 3 right pass, 2 wrong fail, because a guess is right 1 time in 4.
4. A passed size goes one smaller, a failed size one bigger. The test ends when a passed size sits next to a failed one.
5. Second try: when the test would end 2 or more lines worse than the usual result of that eye, the size that was just failed is shown again and needs one more right answer than normal (letters and numbers 3, E directions 4). Each size gets one second try at most.
6. The result is the smallest passed size.

The usual result is the middle value of the last 7 results of that eye measured the same way (same distance, characters and spectacles). It needs at least 3 of them, so the first days run without the second try.

Why the second try: a child slips now and then. Without it, two slips at one size end the test there. In a simulation (letters, a child who slips 1 time in 10) 9.3% of the tests of an unchanged eye ended 2 or more lines too poor, with it 0.9%. The price: an eye that really got 3 lines worse reads about a quarter line too good on that day (noticed in 95.0% of the tests instead of 96.3%) and its test is about 4 showings longer. The simulated child is an assumption, not a measurement.

Details:

- Letters are the ten of the standard eye charts: C D H K N O R S V Z. Numbers are 2 3 5 6 8 9. They are about equally hard to read.
- A letter never comes twice in a row. Numbers and E directions may repeat, because with so few characters a child who knows that nothing repeats could guess better.
- A short blank separates two showings. Right and Wrong stay off for half a second after an answer, so a double tap cannot score the next character.
- The bar at the bottom counts the showings but never names the character. At 1 m and 2 m that text would be bigger than the smallest test characters. The parent reads the character on the screen.
- Undo takes the last answer back, also the last answer of an eye.
- Every finished eye is saved at once. Stop, or the iPad closing the app, keeps the eyes that are finished.
- Always black on white.

## Sizes and units

- A 6/6 character is 5 minutes of arc high: 1.454 mm for every metre of distance (`js/acuity.js`).
- logMAR 0.0 is 6/6. Each 0.1 is one line of an eye chart, 1.26 times bigger. Lower is better.
- Sizes on the screen come from the screen size in Settings: iPad (132 points per inch), iPad mini (163), or measured with a bank card.
- The smallest size shown is 7 screen points. At 1 m an iPad cannot go below 6/6, the result then reads "6/6 or better". 3 m reaches 6/3.
- Letters and numbers are drawn in bold Helvetica or Arial, close to chart letters but not identical. The E is a true chart shape (5 by 5 grid).

## The result text

Copy for AI puts one text block on the clipboard: date, method, result per eye, change against the last test and the average of the last 7, every showing, and a note that tells the AI how to save and read it. When a size got a second try, the line of that eye says so. Example:

```
EYE TEST RESULT
Date: 2026-12-13 18:42 +05:30
Test: daily test, automatic. Characters: Letters (C D H K N O R S V Z), black on white.
Distance: 3 m. Spectacles: on. Screen size: iPad.

Right eye: 6/9.5 (logMAR 0.2), characters 6.9 mm high, 7 right of 10.
Left eye: 6/12 (logMAR 0.3), characters 8.7 mm high, 6 right of 9.

Change:
Right eye: same as the last test (2026-12-12), average of the last 5 tests 6/10 (logMAR 0.22).
Left eye: 1 line worse than the last test (2026-12-12), average of the last 5 tests 6/10 (logMAR 0.24).

Showings in the order shown (size as logMAR, character, R right or W wrong):
Right eye: 1.0 K R, 0.8 O R, 0.6 H R, 0.4 D R, 0.2 Z R, 0.0 O W, 0.1 H W, 0.1 C W, 0.2 D R, 0.2 H R
Left eye: ...

Note for the AI: ...
```

A result is compared only with earlier daily tests of the same eye done the same way: same distance, same characters, same spectacles setting. The trend chart in History shows all daily tests.

## Saved data and backup

- Everything is saved only on the iPad (`localStorage`, key `eyetest.v2`). Nothing is sent anywhere.
- Removing the app from the Home Screen or clearing the website data deletes the results.
- Backup: History, Copy all history. The text ends with a backup part. Restore from text reads it back and never doubles a test. Several histories pasted one after the other are all read.
- Copy last 30 days gives the same text for the recent tests only. The full history grows to about 700 kB in a year of daily tests, too much for most AI chats. Its backup part restores only those tests, so it is not a full backup.
- Saved data that cannot be read, or has the wrong shape, is kept as a copy under `eyetest.v2.corrupt` and the app starts empty. Settings then shows Copy unreadable data and Delete the copy.
- When the device refuses to save (storage full), the app says so and shows no "saved" message. When the browser blocks storage altogether, the home screen says that results cannot be saved.
- Opened in a Safari tab instead of from the Home Screen, the home screen warns that Safari can delete the results after 7 days without a visit. The Home Screen app and Safari keep separate data.
- When the app is open twice, a save in one is taken over by the other.
- No name of a child is in the code. The optional name from Settings stays on the device and in the copied texts.

## Install on the iPad

1. Open the web address of the app in Safari.
2. Tap Share, then Add to Home Screen.
3. Open it from the Home Screen icon. It runs full screen and works without internet after the first open.

A new version is loaded in the background, checked at each open and each time the app comes back to the front. The home screen then shows "New version ready. Tap to reload."

Pinch zoom is switched off, because a zoomed page would draw every character bigger than calculated. Measure the screen with the card in the same display mode you test in (Display Zoom changes the size of a point).

## Files

| File | What it is |
|---|---|
| `index.html` | The page with all screens. No inline code or styles (strict security policy). |
| `css/app.css` | Styles |
| `js/app.js` | The screens |
| `js/acuity.js` | Vision maths: sizes, logMAR, 6/x |
| `js/staircase.js` | The rule of the daily test |
| `js/store.js` | Saved data: checks, upgrade from version 1, backup and restore |
| `js/report.js` | The result texts |
| `js/glyphs.js` | Characters, symbols and how they are drawn |
| `js/version.js` | Version number |
| `sw.js` | Service worker for offline use, one cache per version |
| `manifest.webmanifest`, `icon-*.png` | Home Screen name and icons |
| `tests/unit.test.mjs` | Unit tests of maths, rule, saved data and texts |
| `tests/e2e.mjs` | Browser tests of every screen at four iPad sizes |

## Change, test, release

No build step and no packages.

- Try it on a PC: `python -m http.server 8000` in this folder, then open `http://localhost:8000`.
- Unit tests: `node --test tests/unit.test.mjs`
- Browser tests: `node tests/e2e.mjs` (needs Chrome or Edge, set `CHROME_PATH` if it is not found). Set `EYETEST_SHOTS` to a folder to get screenshots.
- Release: put the same new version in `js/version.js`, `sw.js` and `package.json`, add any new file to the list in `sw.js`, run both test sets, then push. Two unit tests fail when a version or a file is forgotten.

Needs iPadOS 15 or newer. The tests run in Chrome. Safari on the iPad is checked by hand.
