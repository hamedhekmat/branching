# Space Colonization — Interactive Branching Visualizer

An interactive browser-based simulation of the Space Colonization algorithm (Runions et al. 2007). Organic, tree-like structures grow from user-placed seed points toward a cloud of "attractor" points, consuming them as the branches arrive. As the tree grows, generative audio driven by the algorithm's internal state plays in real time: branch spawns trigger pentatonic pluck notes whose pitch reflects depth in the tree, attractor consumption produces soft percussive hits, the reverb wetness opens up during dense multi-tip growth, and a low drone fades in when growth completes.

## Running Locally

Open `index.html` directly in any modern browser, **or** serve it with a trivial static server to avoid any CDN/CORS edge cases:

```bash
python -m http.server
# then open http://localhost:8000
```

No build step, no npm, no configuration needed.

## Deploying

**GitHub Pages**
1. Push the four files (`index.html`, `styles.css`, `sketch.js`, `README.md`) to a GitHub repository.
2. Go to **Settings → Pages**, set Source to the `main` branch, root folder, and click Save.
3. Your site is live at `https://<username>.github.io/<repo-name>`.

**Netlify Drop**
Drag the project folder to [drop.netlify.com](https://drop.netlify.com). Done — no account required, instant URL.

## How to Use

| Action | Effect |
|---|---|
| Click canvas (Attractor mode) | Place an attractor dot |
| Click canvas (Seed mode) | Place a root seed (tree grows from here) |
| Right-click canvas | Remove nearest attractor within 28 px |
| **Randomize Attractors** | Scatter 280 random attractors across the canvas |
| **Play / Pause** | Start or pause the simulation (audio initialises on first Play) |
| **Reset** | Clear the tree; keep seeds and attractors for another run |
| **Clear All** | Wipe everything |
| **Mode toggle** | Switch between Place Attractor and Place Seed |

All sliders affect the running simulation in real time — no reset needed.

## Audio Mapping

- **Branch spawns → pluck notes.** Each new branch triggers a short plucked-string note. Pitch follows a **C minor pentatonic scale** across three octaves (C3–Bb5). Shallow branches near the root play low notes; deeper branches play progressively higher ones. Up to 8 notes fire per frame, staggered by 25 ms to avoid clicks.
- **Attractor consumption → percussive hits.** Each time the kill radius sweeps away attractors, a soft membrane-drum strike sounds. Velocity scales with how many attractors were consumed in that step.
- **Active growing tips → reverb wetness.** The more branch tips actively chasing attractors, the wetter (more reverberant) the output sounds. When growth narrows to a few final tips the space dries out noticeably.
- **Growth completion → low drone.** When no attractors remain, a sine-wave drone on C2 fades in over ~2.5 seconds, sustains briefly, then fades out — a signal that the tree has finished growing.
