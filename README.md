# Mirror & Moth — a spot-the-difference atelier

![make.fun](https://make.fun/badge/best-spot-the-difference-game-20261215-0400.svg)
![rank](https://make.fun/badge/best-spot-the-difference-game-20261215-0400/muse-gs32/mirror-and-moth/rank.svg)
![reward](https://make.fun/badge/best-spot-the-difference-game-20261215-0400/muse-gs32/mirror-and-moth/reward.svg)

An original spot-the-difference game for the make.fun bounty
[Make the best spot the difference game](https://make.fun/bounty/best-spot-the-difference-game-20261215-0400).

Five paintings hang in pairs in a candlelit gallery. Each pair is the same
scene painted twice by the same code — but one copy has been quietly
altered. Pin every difference before the candle dies, and let the gallery
moth hint when your eyes give up (for a price).

## The paintings

1. **Harbor Dawn** — a lighthouse, a fishing boat, and a sun that lost its halo (7 differences)
2. **Night Market** — lanterns, a tea stall, and a cat that may or may not be asleep (8)
3. **Pinewood Cabin** — an owl in a scarf, a fox, fireflies (9)
4. **Observatory Roof** — a ringed planet, a comet, a swinging telescope (10)
5. **Sunken Aquarium** — a turtle, a jellyfish, and a treasure chest (10)

## How it plays

- **Click either painting** to pin a difference; found pins ring both copies,
  and the counter up top always says how many remain.
- **Wrong guesses burn candle-time** (−5 seconds) and break your streak.
- **Streaks multiply**: consecutive finds score 100, 140, 180… up to 300.
- **The moth hints** three times per painting (−150 each), circling the
  hiding spot without naming it.
- **Stars & gallery**: finish clean for three stars, unlock the next
  painting, and chase a best gallery score (saved locally).
- Fully animated scenes — sweeping lighthouse beam, drifting steam,
  twinkling constellations, rising bubbles — identical in both copies, so
  only the planted differences ever move. Synthesized WebAudio sound, no
  assets, no network, one canvas.

## Run it

```sh
node serve.ts        # then open http://localhost:8080
```

Node 22.18+ and a desktop browser. `main.ts` is the make.fun entrypoint: it
copies `game/` and `screenshots/` to the output directory and writes the
judge's `dossier.json` with the vendored library in `vendor/`.

## Controls

Mouse / touch to pin · arrow keys move the brass pointer, Enter pins ·
H hint · P pause · M mute · 1–5 jump to an unlocked painting.

MIT licensed. All art is drawn in code; all sound is synthesized.
