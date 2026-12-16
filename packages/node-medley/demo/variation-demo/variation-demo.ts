import path from 'node:path';
import { createMedley } from '../..';

// `offsetSeconds` and `gainDb` of the variations were measured by Stemia
const TRACKS = [
  {
    file: 'fsm-team-escp-enlia-dancing-into-the-twilight',
    offsetSeconds: -0.02505634,
    gainDb: 0.62
  },
  {
    file: 'luke-bergs-dreamcatcher',
    offsetSeconds: -0.0501132,
    gainDb: 2.45
  },
  {
    file: 'luke-bergs-iva-rii-if-only',
    offsetSeconds: -0.05011391,
    gainDb: 1.93
  }
].map(({ file, ...variation }) => ({
  path: path.join(__dirname, `${file}.mp3`),
  variation: {
    path: path.join(__dirname, `${file}-no_vocals.mp3`),
    ...variation
  }
}));

const ESC = '\x1b';
const CSI = `${ESC}[`;

const ansi = {
  saveCursor: `${ESC}7`,
  restoreCursor: `${ESC}8`,
  cursorHome: `${CSI}H`,
  eraseLine: `${CSI}K`,
  dim: `${CSI}2m`,
  reset: `${CSI}0m`,
  moveTo: (row: number, col = 1) => `${CSI}${row};${col}H`,
  scrollRegion: (top: number, bottom: number) => `${CSI}${top};${bottom}r`,
};

async function main() {
  const { queue, medley } = createMedley({ logging: false });

  const rows = () => process.stdout.rows ?? 24;

  // The HUD takes the last 3 rows, the log scrolls above it
  const hudHeight = 3;
  const logBottom = () => rows() - hudHeight;
  const hudRow = (n: 1 | 2 | 3) => ansi.moveTo(logBottom() + n);

  const hint = '◀ ▶ seek   ⬆ ⬇ mix   N next track   Ctrl+C quit';

  function setupTerminal() {
    process.stdout.write(
      ansi.scrollRegion(1, logBottom()) +
      ansi.cursorHome
    );
  }

  function teardownTerminal() {
    process.stdout.write(
      ansi.scrollRegion(1, rows()) +
      ansi.moveTo(rows())
    );
  }

  function render() {
    const width = 30;

    const p = medley.getDeckPositions();
    const cur = p?.current ?? 0;
    const dur = p?.duration ?? 0;
    const seekFrac = dur > 0 ? cur / dur : 0;

    const seekChars = '─'.repeat(width).split('');
    seekChars[Math.round(seekFrac * (width - 1))] = '┼';

    const mixChars = '─'.repeat(width).split('');
    mixChars[Math.round(medley.variationMix * (width - 1))] = '┼';

    process.stdout.write(
      ansi.saveCursor +
      hudRow(1) + ansi.eraseLine +
      `pos ◀    ${seekChars.join('')}    ▶  ${cur.toFixed(1)}/${dur.toFixed(1)}s` +
      hudRow(2) + ansi.eraseLine +
      `mix ⬇dry ${mixChars.join('')} ⬆wet  ${(medley.variationMix * 100).toFixed(0)}%` +
      hudRow(3) + ansi.eraseLine +
      `${ansi.dim}${hint}${ansi.reset}` +
      ansi.restoreCursor
    );
  };

  function log(...args: any[]) {
    process.stdout.write(ansi.saveCursor + ansi.moveTo(logBottom()));
    console.log(...args);
    process.stdout.write(ansi.restoreCursor);
    render();
  }

  setupTerminal();

  setInterval(render, 1000 / 10);

  let next = 0;

  medley.on('enqueueNext', (done) => {
    const track = TRACKS[next++ % TRACKS.length];

    queue.add({
      path: track.path,
      variations: { noVocals: track.variation }
    } as any);

    done(true);
  });

  medley.on('loaded', (deck, trackPlay) => {
    const trackPath = (trackPlay.track as any).path as string;
    log(`[loaded] deck=${deck}  track=${path.basename(trackPath)}`);
  });

  medley.on('unloaded', (deck) => {
    log(`[unloaded] deck=${deck}`);
  });

  medley.currentVariation = 'noVocals';
  medley.variationMix = 0;

  medley.play();

  process.stdin.on('data', (key: string) => {
    const codes = Array.from({ length: 3 }).map((_, i) => key.charCodeAt(i));

    // Ctrl+C
    if (codes[0] === 0x03) {
      teardownTerminal();
      process.exit();
    }

    // N — skip to the next track
    if (key === 'n' || key === 'N') {
      log('[skip]');
      medley.fadeOut();
    }

    if (codes[0] === 0x1b && codes[1] === 0x5b) {
      // Up/Down — variation mix
      if (codes[2] === 0x41 || codes[2] === 0x42) {
        const dir = codes[2] === 0x41 ? 1 : -1;
        medley.variationMix = Math.min(1, Math.max(0, medley.variationMix + 0.05 * dir));
      }

      // Left/Right — seek ±5s
      if (codes[2] === 0x43 || codes[2] === 0x44) {
        const dir = codes[2] === 0x43 ? 1 : -1;
        const pos = medley.getDeckPositions()?.current ?? 0;
        medley.seek(Math.max(0, pos + 5 * dir));
      }
    }
  });

  process.on('exit', teardownTerminal);

  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
}

main().catch(console.error);
