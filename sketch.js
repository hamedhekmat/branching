'use strict';

// ─── Audio Engine ──────────────────────────────────────────────────────────────
const AudioEngine = (() => {
  let _initPromise = null;
  let initialized  = false;

  let masterVol, reverb;
  let branchFilter, branchLFO;           // LFO modulates filter on branch chain
  const POOL_SIZE = 8;
  const voicePool = [];                   // { synth, panner } — per-note stereo pan
  let voiceIdx    = 0;
  let killSynth;                          // PluckSynth — attractor-consumed events only
  let padSynth, padGain;                  // sustained pad tracks active tip count
  let droneSynth, droneGain;             // completion drone
  let droneActive = false;

  // C major pentatonic — all notes consonant with root C
  const NOTES = [
    'C3','D3','F3','G3','A3',
    'C4','D4','F4','G4','A4',
    'C5','D5','F5','G5','A5',
  ];

  async function _doInit() {
    await Tone.start();

    const initDb = parseFloat(document.getElementById('sl-volume').value);
    masterVol = new Tone.Volume(initDb).toDestination();

    reverb = new Tone.Reverb({ decay: 3.5, preDelay: 0.02 });
    reverb.connect(masterVol);
    reverb.wet.value = 0.2;
    await reverb.generate();

    // Low-pass filter on branch synth chain; LFO sweeps it ±400 Hz at 0.2 Hz.
    // LFO connects additively: base 1200 Hz + LFO [-400, +400] = [800, 1600] Hz.
    branchFilter = new Tone.Filter(1200, 'lowpass').connect(reverb);
    branchLFO    = new Tone.LFO({ frequency: 0.2, min: -400, max: 400, type: 'sine' });
    branchLFO.connect(branchFilter.frequency);
    branchLFO.start();

    // Voice pool: Synth + Panner pairs for per-note stereo placement.
    // Tone.Synth uses a continuous oscillator — safe for rapid triggering.
    for (let i = 0; i < POOL_SIZE; i++) {
      const panner = new Tone.Panner(0).connect(branchFilter);
      const synth  = new Tone.Synth({
        oscillator: { type: 'triangle' },
        envelope:   { attack: 0.005, decay: 0.28, sustain: 0, release: 0.12 },
      }).connect(panner);
      synth.volume.value = -14;
      voicePool.push({ synth, panner });
    }

    // PluckSynth for attractor-consumed events only.
    // Triggered at most once per frame (~30 Hz) — safely below the rapid-retrigger
    // threshold that caused InvalidStateError on the old per-branch PluckSynth pool.
    killSynth = new Tone.PluckSynth({ attackNoise: 1.2, dampening: 4200, resonance: 0.94 });
    killSynth.volume.value = -16;
    killSynth.connect(reverb);

    // Pad synth: fatsawtooth held note, gain = normalised active-tip count.
    padSynth = new Tone.Synth({
      oscillator: { type: 'fatsawtooth' },
      envelope:   { attack: 1.0, decay: 0, sustain: 1, release: 2 },
    });
    padGain = new Tone.Gain(0);
    padSynth.connect(padGain);
    padGain.connect(reverb);
    padSynth.triggerAttack('C2', Tone.now() + 0.1); // sustained; gain controls audibility

    // Completion drone
    droneSynth = new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope:   { attack: 2.5, decay: 0, sustain: 1, release: 4 },
    });
    droneGain = new Tone.Gain(0);
    droneSynth.connect(droneGain);
    droneGain.connect(reverb);

    initialized = true;
  }

  function init() {
    if (!_initPromise) _initPromise = _doInit().catch(e => {
      console.error('AudioEngine init failed:', e);
      _initPromise = null; // allow retry on next Play click
    });
    return _initPromise;
  }

  function setVolume(db) {
    if (!initialized) return;
    try { masterVol.volume.rampTo(db, 0.1); } catch (_) {}
  }

  // Branch-spawn note. pan is -1 (hard left) to +1 (hard right) from branch angle.
  function triggerBranch(depth, maxDepth, timeOffset, pan) {
    if (!initialized) return;
    try {
      const t     = Math.min(depth / Math.max(maxDepth, 1), 0.99);
      const note  = NOTES[Math.floor(t * NOTES.length)];
      const voice = voicePool[voiceIdx % POOL_SIZE];
      voiceIdx    = (voiceIdx + 1) % POOL_SIZE;
      voice.panner.pan.rampTo(Math.max(-1, Math.min(1, pan)), 0.05);
      voice.synth.triggerAttackRelease(note, 0.28, Tone.now() + 0.02 + timeOffset);
    } catch (_) {}
  }

  // Attractor-consumed pluck. Pitch maps loosely to number killed.
  function triggerAttractorKill(count) {
    if (!initialized || count === 0) return;
    try {
      const killNotes = ['G2','A2','C3','D3','F3','G3'];
      const note = killNotes[Math.min(Math.floor(count / 2), killNotes.length - 1)];
      killSynth.triggerAttack(note, Tone.now() + 0.01);
    } catch (_) {}
  }

  // Reverb wet tracks normalised tip density.
  function setReverbWet(activeTips, maxTips) {
    if (!initialized) return;
    try { reverb.wet.rampTo(Math.min(activeTips / Math.max(maxTips, 1), 1) * 0.65, 0.4); } catch (_) {}
  }

  // Pad volume tracks normalised tip density (0 = silence).
  function setPadLevel(activeTips, maxTips) {
    if (!initialized) return;
    try {
      const level = Math.min(activeTips / Math.max(maxTips, 1), 1) * 0.3;
      padGain.gain.rampTo(level, 0.5);
    } catch (_) {}
  }

  // Fade-in low drone on completion; pad fades out simultaneously.
  function triggerCompletion() {
    if (!initialized || droneActive) return;
    try {
      droneActive = true;
      padGain.gain.rampTo(0, 2.5);          // pad hands off to drone
      droneSynth.triggerAttack('C2', Tone.now() + 0.05);
      droneGain.gain.rampTo(0.45, 2.5);
      setTimeout(() => {
        try { droneGain.gain.rampTo(0, 3.5); } catch (_) {}
        setTimeout(() => {
          try { droneSynth.triggerRelease(Tone.now()); } catch (_) {}
          droneActive = false;
        }, 3600);
      }, 5000);
    } catch (_) { droneActive = false; }
  }

  function resetDrone() {
    droneActive = false;
    if (!initialized) return;
    try { droneGain.gain.rampTo(0, 0.4); } catch (_) {}
    try { padGain.gain.rampTo(0, 0.5);  } catch (_) {}
  }

  return {
    init, setVolume,
    triggerBranch, triggerAttractorKill,
    setReverbWet, setPadLevel,
    triggerCompletion, resetDrone,
  };
})();


// ─── p5 Instance-mode Sketch ───────────────────────────────────────────────────
new p5((p) => {

  // ── State ─────────────────────────────────────────────────────────────────────
  // Node shape: { x, y, parent: index|-1, depth, weight, pan }
  let nodes      = [];
  let attractors = []; // { x, y }
  let seeds      = []; // { x, y }  root positions kept through Reset
  let pulses     = []; // { x, y, life, maxLife }  attractor-kill visual flash

  let running        = false;
  let growthComplete = false;
  let audioReady     = false;
  let mode           = 'attractor'; // 'attractor' | 'seed'
  let maxDepth       = 1;
  let maxTips        = 1;

  // ── Param accessors (read live from DOM each frame) ───────────────────────────
  const getAttractionRadius = () => +document.getElementById('sl-attraction').value;
  const getKillRadius       = () => +document.getElementById('sl-kill').value;
  const getSegmentLength    = () => +document.getElementById('sl-segment').value;
  const getGrowthSpeed      = () => +document.getElementById('sl-speed').value | 0;
  const getBoundingShape    = () => document.getElementById('sel-shape').value;
  // Tropism: positive = downward (gravity), negative = upward (phototropism)
  const getTropism          = () => +document.getElementById('sl-tropism').value;
  const getVenationMode     = () => document.getElementById('sel-venation').value;
  const getTipSplitting     = () => document.getElementById('cb-tipsplit').checked;
  const getMurrayLaw        = () => document.getElementById('cb-murray').checked;
  const getBrushSize        = () => +document.getElementById('sl-brush').value;

  const MAX_NODES  = 6000; // closed venation creates more lateral branches simultaneously
  const MAX_PULSES = 120;

  // Branch color gradient: warm root (#c8a96e) → cool tip (#4ecdc4)
  const C_ROOT = { r: 200, g: 169, b: 110 };
  const C_TIP  = { r:  78, g: 205, b: 196 };

  // ── Node factory ─────────────────────────────────────────────────────────────
  function makeRootNode(x, y) {
    return { x, y, parent: -1, depth: 0, weight: 1, pan: 0 };
  }

  // ── Bounding shape ────────────────────────────────────────────────────────────
  // Returns true if (x, y) is inside the currently selected shape.
  function insideShape(x, y) {
    const shape = getBoundingShape();
    if (shape === 'none') return true;
    const cx = p.width / 2, cy = p.height / 2;
    if (shape === 'circle') {
      const r = Math.min(p.width, p.height) * 0.42;
      const dx = x - cx, dy = y - cy;
      return dx * dx + dy * dy <= r * r;
    }
    if (shape === 'leaf') {
      // Vesica piscis: intersection of two circles forms an almond/leaf outline.
      const ro  = Math.min(p.width, p.height) * 0.38;
      const off = ro * 0.52;
      const dx  = x - cx;
      const dy1 = y - (cy - off), dy2 = y - (cy + off);
      return (dx * dx + dy1 * dy1 <= ro * ro) && (dx * dx + dy2 * dy2 <= ro * ro);
    }
    if (shape === 'rectangle') {
      return Math.abs(x - cx) <= p.width * 0.36 && Math.abs(y - cy) <= p.height * 0.40;
    }
    return true;
  }

  // ── Editable readout spans ────────────────────────────────────────────────────
  // Clicking a readout value replaces it with a number input; Enter/blur commits.
  function makeEditable(sl, rd, cb) {
    rd.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (rd.parentNode.querySelector('.readout-input')) return; // already open

      const inp = document.createElement('input');
      inp.type        = 'number';
      inp.className   = 'readout-input';
      inp.value       = sl.value;
      inp.min         = sl.min;
      inp.max         = sl.max;
      inp.step        = sl.step;
      rd.style.display = 'none';
      rd.after(inp);
      inp.focus();
      inp.select();

      function commit() {
        let v = parseFloat(inp.value);
        if (isNaN(v)) v = parseFloat(sl.value);
        v = Math.max(parseFloat(sl.min), Math.min(parseFloat(sl.max), v));
        const step = parseFloat(sl.step) || 1;
        v = Math.round(v / step) * step;
        sl.value = v;
        rd.textContent = sl.id === 'sl-tropism' ? v.toFixed(2) : String(v);
        rd.style.display = '';
        inp.remove();
        sl.dispatchEvent(new Event('input')); // fire callbacks
        if (cb) cb(String(v));
      }

      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter')  { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { rd.style.display = ''; inp.remove(); }
      });
      inp.addEventListener('blur', commit);
    });
  }

  // ── Attractor brush ───────────────────────────────────────────────────────────
  // Places a cluster of attractors around (cx, cy) within the current brush radius.
  function paintAttractors(cx, cy) {
    const r     = getBrushSize();
    const count = r <= 3 ? 1 : Math.max(1, Math.round(r / 12));
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const dist  = Math.sqrt(Math.random()) * r; // uniform in circle
      const x = cx + Math.cos(angle) * dist;
      const y = cy + Math.sin(angle) * dist;
      if (x >= 0 && x <= p.width && y >= 0 && y <= p.height) {
        attractors.push({ x, y, fresh: true, influencingNodes: [] });
      }
    }
    growthComplete = false;
  }

  // ── Relative neighborhood (used by closed venation) ──────────────────────────
  // Returns the indices of nodes that are in the relative neighborhood of attractor a.
  // Node v is included if no other node u satisfies BOTH:
  //   d(a, u) < d(a, v)   (u is closer to the attractor)
  //   d(u, v) < d(a, v)   (u is also close to v — i.e., u is "between" a and v)
  // This selects only the frontline nodes; nodes shielded by a nearer node are excluded.
  function relativeNeighborhood(a, ar2) {
    const inRange = [];
    for (let j = 0; j < nodes.length; j++) {
      const dx = a.x - nodes[j].x, dy = a.y - nodes[j].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < ar2) inRange.push({ idx: j, d: Math.sqrt(d2) });
    }
    if (inRange.length <= 1) return inRange.map(e => e.idx);

    // Port of Webb's exact condition:
    // p0 is dominated (excluded) if any p1 satisfies BOTH:
    //   d(attractor, p1) <= d(attractor, p0)   [p1 is at least as close]
    //   d(attractor, p0)  > d(p0, p1)           [p1 is between attractor and p0]
    const result = [];
    outer: for (const cand of inRange) {
      for (const other of inRange) {
        if (other.idx === cand.idx) continue;
        if (other.d > cand.d) continue;               // p1 must be closer or equal
        const dx = nodes[other.idx].x - nodes[cand.idx].x;
        const dy = nodes[other.idx].y - nodes[cand.idx].y;
        const p0ToP1 = Math.sqrt(dx * dx + dy * dy);
        if (cand.d > p0ToP1) continue outer;          // dominated → exclude
      }
      result.push(cand.idx);
    }
    return result;
  }

  // ── Full prune (run once on placement, not per-step) ─────────────────────────
  function pruneAgainstAll() {
    const kr2 = getKillRadius() ** 2;
    let w = 0;
    for (let i = 0; i < attractors.length; i++) {
      const a = attractors[i];
      let hit = false;
      for (const n of nodes) {
        const dx = a.x - n.x, dy = a.y - n.y;
        if (dx * dx + dy * dy < kr2) { hit = true; break; }
      }
      if (!hit) attractors[w++] = a;
    }
    attractors.length = w;
  }

  // ── Space Colonization: one step ─────────────────────────────────────────────
  // Returns { newCount, killedPositions, activeTips, complete }
  function step() {
    if (nodes.length === 0)        return { newCount: 0, killedPositions: [], activeTips: 0, complete: false };
    if (nodes.length >= MAX_NODES) return { newCount: 0, killedPositions: [], activeTips: 0, complete: true  };
    if (attractors.length === 0)   return { newCount: 0, killedPositions: [], activeTips: 0, complete: true  };

    const ar2      = getAttractionRadius() ** 2;
    const kr2      = getKillRadius() ** 2;
    const venation = getVenationMode();
    const influence = new Map(); // nodeIndex → { dx, dy }

    // 1. Accumulate influence vectors per node.
    //
    //    Open:   each attractor votes for its single closest node within attraction radius.
    //    Closed: each attractor computes its relative neighborhood — the subset of nearby
    //            nodes not "shielded" by a closer node. All neighborhood nodes are pulled
    //            toward the attractor simultaneously. Nodes already in the kill zone stop
    //            growing but still count toward the removal check (so the attractor stays
    //            alive until all associated branches have arrived).
    for (let i = 0; i < attractors.length; i++) {
      const a = attractors[i];

      if (venation === 'closed') {
        const neighborNodes = relativeNeighborhood(a, ar2);
        // Always update influencingNodes (including to []) so the kill check
        // never operates on stale data from a previous step.
        a.influencingNodes = neighborNodes;
        if (neighborNodes.length === 0) continue;

        // Nodes already inside the kill zone stop growing toward this attractor,
        // but they still count when checking whether all branches have arrived.
        const nodesToGrow = neighborNodes.filter(jdx => {
          const dx = a.x - nodes[jdx].x, dy = a.y - nodes[jdx].y;
          return dx * dx + dy * dy >= kr2;
        });

        if (nodesToGrow.length > 0) {
          a.fresh = false; // allow removal once all nodes have arrived
          for (const jdx of nodesToGrow) {
            const dx = a.x - nodes[jdx].x, dy = a.y - nodes[jdx].y;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len === 0) continue;
            if (influence.has(jdx)) {
              const v = influence.get(jdx);
              v.dx += dx / len; v.dy += dy / len;
            } else {
              influence.set(jdx, { dx: dx / len, dy: dy / len });
            }
          }
        }
      } else {
        // Open: single closest node within attraction radius.
        let minD2 = ar2, closest = -1;
        for (let j = 0; j < nodes.length; j++) {
          const dx = a.x - nodes[j].x, dy = a.y - nodes[j].y;
          const d2 = dx * dx + dy * dy;
          if (d2 < minD2) { minD2 = d2; closest = j; }
        }
        if (closest < 0) continue;
        const dx = a.x - nodes[closest].x, dy = a.y - nodes[closest].y;
        const len = Math.sqrt(minD2);
        if (len === 0) continue;
        if (influence.has(closest)) {
          const v = influence.get(closest);
          v.dx += dx / len; v.dy += dy / len;
        } else {
          influence.set(closest, { dx: dx / len, dy: dy / len });
        }
      }
    }

    // In open mode no influence means truly done. In closed mode, influence can be
    // empty while branches are sitting in kill zones waiting for the last node to
    // arrive — skip the early return and let the kill pass run.
    if (influence.size === 0 && venation === 'open') {
      return { newCount: 0, killedPositions: [], activeTips: 0, complete: true };
    }

    // 2. Spawn one child per influenced node.
    const seg     = getSegmentLength();
    const tropism = getTropism();
    const newNodes = [];
    for (const [idx, v] of influence) {
      // Add small random jitter before normalising to prevent directional deadlock
      // when opposing attractor vectors cancel to near-zero (mirrors Webb's getAverageDirection).
      v.dx += (Math.random() - 0.5) * 0.1;
      v.dy += (Math.random() - 0.5) * 0.1;
      const len = Math.sqrt(v.dx * v.dx + v.dy * v.dy);
      if (len === 0) continue;
      let dx = v.dx / len;
      let dy = v.dy / len + tropism;
      const dl = Math.sqrt(dx * dx + dy * dy);
      if (dl > 0) { dx /= dl; dy /= dl; }
      const nx    = nodes[idx].x + dx * seg;
      const ny    = nodes[idx].y + dy * seg;
      const depth = nodes[idx].depth + 1;
      const pan   = Math.atan2(dy, dx) / Math.PI;
      newNodes.push({ x: nx, y: ny, parent: idx, depth, weight: 1, pan });
      if (depth > maxDepth) maxDepth = depth;
    }
    for (const n of newNodes) nodes.push(n);

    // 3. Prune attractors.
    //    Open:   remove as soon as any new node enters kill radius.
    //    Closed: remove only when ALL influencing nodes are within kill radius
    //            (the "fresh" flag prevents removal on the very first frame so
    //            branches have at least one step to start moving toward the attractor).
    const killedPositions = [];
    let w = 0;
    for (let i = 0; i < attractors.length; i++) {
      const a = attractors[i];
      let hit = false;

      if (venation === 'closed') {
        // Remove when ALL current influencing nodes are within kill distance.
        // The fresh flag is intentionally omitted: pruneAgainstAll() handles
        // pre-existing close nodes at placement time, and with segment length > kill
        // radius a node can overshoot into the kill zone on its first step without
        // ever setting fresh=false — keeping that guard causes permanent stalls.
        if (a.influencingNodes && a.influencingNodes.length > 0) {
          hit = a.influencingNodes.every(jdx => {
            const dx = a.x - nodes[jdx].x, dy = a.y - nodes[jdx].y;
            return dx * dx + dy * dy < kr2;
          });
        }
      } else {
        for (const n of newNodes) {
          const dx = a.x - n.x, dy = a.y - n.y;
          if (dx * dx + dy * dy < kr2) { hit = true; break; }
        }
      }

      if (hit) { killedPositions.push({ x: a.x, y: a.y }); }
      else      { attractors[w++] = a; }
    }
    attractors.length = w;

    // 4. Tip splitting: uninfluenced tips spontaneously bifurcate.
    if (getTipSplitting() && nodes.length < MAX_NODES) {
      const SPLIT_PROB  = 0.02;
      const SPLIT_ANGLE = Math.PI / 6;

      const hasChildren = new Set();
      for (const n of nodes) if (n.parent >= 0) hasChildren.add(n.parent);

      const splitNodes = [];
      for (let i = 0; i < nodes.length; i++) {
        if (hasChildren.has(i))   continue;
        if (influence.has(i))     continue;
        if (nodes[i].parent < 0) continue;
        if (Math.random() > SPLIT_PROB) continue;

        const n   = nodes[i];
        const par = nodes[n.parent];
        let dx = n.x - par.x, dy = n.y - par.y;
        const dlen = Math.sqrt(dx * dx + dy * dy);
        if (dlen === 0) continue;
        dx /= dlen; dy /= dlen;

        for (const angle of [SPLIT_ANGLE, -SPLIT_ANGLE]) {
          const cos = Math.cos(angle), sin = Math.sin(angle);
          const ndx = dx * cos - dy * sin;
          const ndy = dx * sin + dy * cos;
          const depth = n.depth + 1;
          const pan   = Math.atan2(ndy, ndx) / Math.PI;
          splitNodes.push({ x: n.x + ndx * seg, y: n.y + ndy * seg, parent: i, depth, weight: 1, pan });
          if (depth > maxDepth) maxDepth = depth;
        }
      }
      for (const n of splitNodes) {
        if (nodes.length < MAX_NODES) nodes.push(n);
      }
    }

    const activeTips = influence.size;
    if (activeTips > maxTips) maxTips = activeTips;

    return { newCount: newNodes.length, killedPositions, activeTips, complete: attractors.length === 0 };
  }

  // ── Weight propagation ───────────────────────────────────────────────────────
  // Nodes are always appended after their parents, so reverse iteration propagates
  // child weights to parents in one pass.
  function updateWeights() {
    for (const n of nodes) n.weight = 1;
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].parent >= 0) nodes[nodes[i].parent].weight += nodes[i].weight;
    }
  }

  // ── Tree rendering ────────────────────────────────────────────────────────────
  function drawTree() {
    p.noFill();
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.parent < 0) continue;
      const par = nodes[n.parent];

      // Depth-based color gradient: warm root → cool tip
      const t = n.depth / Math.max(maxDepth, 1);
      const r = Math.round(C_ROOT.r + (C_TIP.r - C_ROOT.r) * t);
      const g = Math.round(C_ROOT.g + (C_TIP.g - C_ROOT.g) * t);
      const b = Math.round(C_ROOT.b + (C_TIP.b - C_ROOT.b) * t);

      // Stroke weight tapers with weight.
      // Murray's Law (exponent 1/3): r ∝ N^(1/3) — faster taper, slender natural-looking branches.
      // sqrt (exponent 1/2): slower taper, chunkier trunk.
      const wExp  = getMurrayLaw() ? Math.cbrt(n.weight) : Math.sqrt(n.weight);
      const w     = Math.min(Math.max(wExp * 0.48, 0.5), 5.5);
      const alpha = Math.min(Math.max(w / 3 + 0.2, 0), 1) * 255;

      p.stroke(r, g, b, alpha);
      p.strokeWeight(w);

      // Quadratic bezier: mid(grandparent→parent) → ctrl: parent → mid(parent→node).
      // Creates smooth curvature through branching points without extra data.
      if (par.parent >= 0) {
        const gp  = nodes[par.parent];
        const mx1 = (gp.x  + par.x) * 0.5, my1 = (gp.y  + par.y) * 0.5;
        const mx2 = (par.x + n.x)   * 0.5, my2 = (par.y + n.y)   * 0.5;
        p.beginShape();
        p.vertex(mx1, my1);
        p.quadraticVertex(par.x, par.y, mx2, my2);
        p.endShape();
      } else {
        // Root segment — no grandparent, straight line is fine.
        p.line(par.x, par.y, n.x, n.y);
      }
    }
  }

  // ── Pulse particles (attractor-kill visual flash) ─────────────────────────────
  function drawPulses() {
    p.noFill();
    for (let i = pulses.length - 1; i >= 0; i--) {
      const pulse    = pulses[i];
      const frac     = 1 - pulse.life / pulse.maxLife; // 0 → 1 as it ages
      const radius   = 3 + frac * 18;
      const alpha    = (pulse.life / pulse.maxLife) * 180;
      p.stroke(255, 220, 100, alpha);
      p.strokeWeight(1);
      p.ellipse(pulse.x, pulse.y, radius * 2, radius * 2);
      if (--pulse.life <= 0) pulses.splice(i, 1);
    }
  }

  // ── Actions ──────────────────────────────────────────────────────────────────
  function reset() {
    nodes          = seeds.map(s => makeRootNode(s.x, s.y));
    pulses         = [];
    growthComplete = false;
    maxDepth = 1; maxTips = 1;
    AudioEngine.resetDrone();
  }

  function clearAll() {
    nodes = []; attractors = []; seeds = []; pulses = [];
    running = false; growthComplete = false;
    maxDepth = 1; maxTips = 1;
    AudioEngine.resetDrone();
    setPlayBtn(false);
  }

  function randomizeAttractors() {
    attractors = [];
    const target = +document.getElementById('sl-attractors').value;
    // Rejection-sample so attractors respect the bounding shape.
    let attempts = 0;
    while (attractors.length < target && attempts < target * 15) {
      attempts++;
      const x = p.random(10, p.width  - 10);
      const y = p.random(10, p.height - 10);
      if (insideShape(x, y)) attractors.push({ x, y, fresh: true, influencingNodes: [] });
    }
    pruneAgainstAll();
    growthComplete = false;
  }

  function setPlayBtn(active) {
    const btn = document.getElementById('btn-play');
    btn.textContent = active ? 'Pause' : 'Play';
    btn.classList.toggle('active', active);
  }

  // ── Setup ─────────────────────────────────────────────────────────────────────
  p.setup = () => {
    const mount = document.getElementById('canvas-mount');
    const cnv   = p.createCanvas(mount.offsetWidth, mount.offsetHeight);
    cnv.parent('canvas-mount');
    cnv.elt.addEventListener('contextmenu', e => e.preventDefault());
    p.smooth();
    p.frameRate(30);

    [
      ['sl-attraction', 'rd-attraction', null],
      ['sl-kill',       'rd-kill',       null],
      ['sl-segment',    'rd-segment',    null],
      ['sl-speed',      'rd-speed',      null],
      ['sl-volume',     'rd-volume',     v => AudioEngine.setVolume(+v)],
      ['sl-attractors', 'rd-attractors', null],
      ['sl-tropism',    'rd-tropism',    null],
      ['sl-brush',      'rd-brush',      null],
    ].forEach(([slId, rdId, cb]) => {
      const sl = document.getElementById(slId);
      const rd = document.getElementById(rdId);
      sl.addEventListener('input', () => {
        // Tropism has fractional steps — show two decimal places.
        rd.textContent = slId === 'sl-tropism' ? parseFloat(sl.value).toFixed(2) : sl.value;
        if (cb) cb(sl.value);
      });
      makeEditable(sl, rd, cb);
    });

    document.getElementById('sel-venation').addEventListener('change', () => {
      const killSl = document.getElementById('sl-kill');
      const killRd = document.getElementById('rd-kill');
      killSl.value = getVenationMode() === 'closed' ? 4 : 10;
      killRd.textContent = killSl.value;
    });

    document.getElementById('btn-play').addEventListener('click', async () => {
      if (!audioReady) {
        try { await AudioEngine.init(); audioReady = true; }
        catch (e) { console.warn('Audio unavailable, continuing silently:', e); }
      }
      running = !running;
      setPlayBtn(running);
    });

    document.getElementById('btn-reset').addEventListener('click', () => {
      reset(); running = false; setPlayBtn(false);
    });
    document.getElementById('btn-clear').addEventListener('click', clearAll);
    document.getElementById('btn-randomize').addEventListener('click', randomizeAttractors);

    const btnMode = document.getElementById('btn-mode');
    btnMode.addEventListener('click', () => {
      mode = mode === 'attractor' ? 'seed' : 'attractor';
      btnMode.textContent = `Mode: Place ${mode === 'seed' ? 'Seed' : 'Attractor'}`;
      btnMode.classList.toggle('active', mode === 'seed');
    });

    // ── Tooltips ──────────────────────────────────────────────────────────────
    const tipEl = document.createElement('div');
    tipEl.id = 'tooltip';
    document.body.appendChild(tipEl);
    document.querySelectorAll('[data-tip]').forEach(el => {
      el.addEventListener('mouseenter', () => {
        tipEl.textContent = el.dataset.tip;
        tipEl.style.display = 'block';
      });
      el.addEventListener('mousemove', e => {
        tipEl.style.left = (e.clientX + 14) + 'px';
        tipEl.style.top  = (e.clientY + 14) + 'px';
      });
      el.addEventListener('mouseleave', () => {
        tipEl.style.display = 'none';
      });
    });
  };

  // ── Draw loop ─────────────────────────────────────────────────────────────────
  // Entire body is wrapped in try/catch so p5 can never call noLoop() on an error.
  p.draw = () => {
    try {
      p.background(14, 14, 18);

      // ── Algorithm ─────────────────────────────────────────────────────────────
      if (running && !growthComplete) {
        const frameStart = performance.now();
        let totalNew = 0, killedPositions = [], activeTips = 0, completed = false;

        for (let s = 0; s < getGrowthSpeed(); s++) {
          if (performance.now() - frameStart > 12) break; // 12 ms frame budget
          const r = step();
          totalNew += r.newCount;
          for (const pos of r.killedPositions) killedPositions.push(pos);
          activeTips = Math.max(activeTips, r.activeTips);
          if (r.complete) { completed = true; break; }
        }

        if (nodes.length > 0) updateWeights();

        // Spawn pulse particles for killed attractors
        for (const pos of killedPositions) {
          if (pulses.length >= MAX_PULSES) break;
          pulses.push({ x: pos.x, y: pos.y, life: 20, maxLife: 20 });
        }

        // ── Audio ────────────────────────────────────────────────────────────────
        if (audioReady) {
          if (totalNew > 0) {
            const base   = Math.max(0, nodes.length - totalNew);
            const toPlay = Math.min(totalNew, 8);
            for (let i = 0; i < toPlay; i++) {
              const idx = base + Math.floor(i * totalNew / toPlay);
              if (idx < nodes.length) {
                AudioEngine.triggerBranch(
                  nodes[idx].depth, maxDepth, i * 0.025, nodes[idx].pan ?? 0
                );
              }
            }
          }
          if (killedPositions.length > 0) AudioEngine.triggerAttractorKill(killedPositions.length);
          AudioEngine.setReverbWet(activeTips, maxTips);
          AudioEngine.setPadLevel(activeTips, maxTips);
        }

        if (completed) {
          growthComplete = true; running = false;
          setPlayBtn(false);
          if (audioReady) AudioEngine.triggerCompletion();
        }
      } else if (audioReady) {
        // Fade pad to silence while paused or after completion.
        AudioEngine.setPadLevel(0, 1);
      }

      // ── Draw scene ────────────────────────────────────────────────────────────
      p.noStroke();
      p.fill(255, 255, 110, 30);
      for (const a of attractors) p.ellipse(a.x, a.y, 4, 4);

      p.fill(90, 165, 255, 140);
      for (const s of seeds) p.ellipse(s.x, s.y, 10, 10);

      // Brush cursor: faint circle showing paint radius in attractor mode
      if (mode === 'attractor' && p.mouseX >= 0 && p.mouseX <= p.width &&
          p.mouseY >= 0 && p.mouseY <= p.height) {
        const br = getBrushSize();
        p.noFill();
        p.stroke(255, 220, 100, 60);
        p.strokeWeight(1);
        p.ellipse(p.mouseX, p.mouseY, br * 2, br * 2);
      }

      drawTree();
      drawPulses();

      let status = `nodes: ${nodes.length}   attractors: ${attractors.length}`;
      if (running && nodes.length === 0) status += '   — place a seed first';
      if (growthComplete)                status += '   — growth complete';
      document.getElementById('status').textContent = status;

    } catch (err) {
      console.error('[draw error — loop kept alive]', err);
    }
  };

  // ── Mouse input ───────────────────────────────────────────────────────────────
  p.mousePressed = () => {
    if (p.mouseX < 0 || p.mouseX > p.width || p.mouseY < 0 || p.mouseY > p.height) return;

    if (p.mouseButton === p.RIGHT) {
      const SNAP2 = 28 * 28;
      let best = SNAP2, bestIdx = -1;
      for (let i = 0; i < attractors.length; i++) {
        const dx = attractors[i].x - p.mouseX, dy = attractors[i].y - p.mouseY;
        if (dx * dx + dy * dy < best) { best = dx * dx + dy * dy; bestIdx = i; }
      }
      if (bestIdx >= 0) attractors.splice(bestIdx, 1);
      return false;
    }

    if (p.mouseButton === p.LEFT) {
      if (mode === 'seed') {
        seeds.push({ x: p.mouseX, y: p.mouseY });
        nodes.push(makeRootNode(p.mouseX, p.mouseY));
        pruneAgainstAll();
      } else {
        paintAttractors(p.mouseX, p.mouseY);
      }
    }
    return false;
  };

  // ── Drag to paint attractors ───────────────────────────────────────────────────
  p.mouseDragged = () => {
    if (p.mouseX < 0 || p.mouseX > p.width || p.mouseY < 0 || p.mouseY > p.height) return;
    if (p.mouseButton === p.LEFT && mode === 'attractor') {
      paintAttractors(p.mouseX, p.mouseY);
    }
    return false;
  };

  // ── Window resize ─────────────────────────────────────────────────────────────
  p.windowResized = () => {
    const mount = document.getElementById('canvas-mount');
    const newW  = mount.offsetWidth, newH = mount.offsetHeight;
    if (newW === p.width && newH === p.height) return;
    const sx = newW / p.width, sy = newH / p.height;
    for (const n of nodes)      { n.x *= sx; n.y *= sy; }
    for (const a of attractors) { a.x *= sx; a.y *= sy; }
    for (const s of seeds)      { s.x *= sx; s.y *= sy; }
    for (const pulse of pulses) { pulse.x *= sx; pulse.y *= sy; }
    p.resizeCanvas(newW, newH);
  };

}, document.getElementById('canvas-mount'));
