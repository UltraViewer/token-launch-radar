// Token Radar v4 entry program (Node 22, standard library only).
//
// Reads the sealed snapshot, fits the value ensemble + odds model in
// lib/model.ts,
// writes the ranked board to /output/board.json, the dashboard data to
// /output/data.js, copies dashboard/ and screenshots/ into /output, and
// writes /output/dossier.json with the vendored make.fun library.
//
// Local run:
//   mkdir -p out && MAKEFUN_INPUT_DIR=kit/input MAKEFUN_OUTPUT_DIR=out node main.ts
// Flags --input <snapshot.json|dir> and --output <dir> override the env vars.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };

function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = flag('input', process.env.MAKEFUN_INPUT_DIR ?? '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token-radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token-radar: board refused by self-check: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dash = copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token-radar: screenshots/ holds ${shots.length} images, need 3\n`);
  process.exit(1);
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

process.stdout.write(
  `token-radar v4: ${radar.lanes.total} protocols = ${radar.lanes.ranked} ranked + ${radar.lanes.token} token + ${radar.lanes.setAside} set aside; ` +
    `watchlist ${radar.lanes.watchlistCovered}/${radar.lanes.watchlist}\n` +
    `value: ${radar.value.peers} peers, ensemble slope ${radar.value.slope}, CV miss x${radar.value.cvMiss} (baseline x${radar.value.cvBaselineMiss}), ` +
    `walk-forward x${radar.value.wfMiss} (baseline x${radar.value.wfBaselineMiss}, n=${radar.value.wfN})\n` +
    `odds: AUC ${radar.odds.auc}, Brier ${radar.odds.brier} (base ${radar.odds.baseBrier}), universe ${radar.odds.universe}\n` +
    `verdicts: ${JSON.stringify(radar.verdictCounts)}; wrote board.json, data.js, dashboard (${dash.length} files), screenshots (${shots.length}), dossier.json to ${out}\n`,
);
