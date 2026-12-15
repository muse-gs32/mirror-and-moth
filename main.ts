// Mirror & Moth — make.fun entry point (Node 22, standard library only).
//
// The game itself is plain static files under game/ (index.html plus one ES
// module, no build step, no network, every painting drawn in code). This
// program hands it in: it copies game/ and screenshots/ beside this file
// into the output directory and writes dossier.json — the summary the judge
// reads — using the vendored make.fun library in vendor/makefun-game.ts.
//
// Run it the way the grader does:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Or just play: node serve.ts, then open http://localhost:8080

import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// Caps mirroring the scorer's gate: at most 4 screenshots of 256 KiB each,
// a bounded game tree, and dossier text the judge can actually read.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  const dossier = buildDossier(out, caps);
  writeFileSync(join(out, 'dossier.json'), dossier);
  const shots = readdirSync(join(out, 'screenshots')).filter((f) => /\.(jpe?g|png)$/i.test(f));
  console.log(`Mirror & Moth: dossier written (${dossier.length} bytes, ${shots.length} screenshots) to ${join(out, 'dossier.json')}`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`Mirror & Moth: dossier refused — ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
