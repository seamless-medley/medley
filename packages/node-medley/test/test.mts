import { createMedley, Medley } from '../src/index.ts';
import pkg from '../package.json' with { type: 'json' }

import { extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test, { ExecutionContext } from 'ava';

const __dirname = import.meta.dirname;

test.serial('Native module loading', t => {
  const info = Medley.getInfo();
  t.truthy(info);
  t.is(info.versionString, pkg.version);
});

const tracks = ['mp3', 'opus', 'flac', 'ogg', 'wav', 'aiff'].map(ext => `${__dirname}/bensound-dance.${ext}`);

const middlec = [
  { ext: 'mp3', sampleRate: 44100 },
  { ext: 'opus', sampleRate: 48000 },
  { ext: 'flac', sampleRate: 44100 },
  { ext: 'ogg', sampleRate: 44100 },
  { ext: 'wav', sampleRate: 44100 },
  { ext: 'aiff', sampleRate: 44100 }
]

for (const track of tracks) {
  test.serial(`${extname(track).toUpperCase().substring(1)} Track loading`, t => {
    t.true(Medley.isTrackLoadable(track));
  });
}

test.serial('Exotic MP3 tracks loading', async t => {
  const testTracks: [string, boolean][] = [
    ['invalid-frames1.mp3', true],
    ['invalid-frames2.mp3', true],
    ['invalid-frames3.mp3', true],
    ['rare_frames.mp3', true],
    ['garbage.mp3', true],
    ['excessive_alloc.mp3', false]
   ];

   for (const [track, result] of testTracks) {
    t.is(Medley.isTrackLoadable(__dirname + '/' + track), result, track);
  }
});


const testAudioProperties = (ext: string, sampleRate: number) => (t: ExecutionContext) => {
  const props = Medley.getAudioProperties(`${__dirname}/middlec.${ext}`);

  t.assert(typeof props === 'object', 'Medley.getAudioProperties must return an object');
  t.is(props.channels, 2);
  t.is(props.sampleRate, sampleRate);
  t.assert(typeof props.bitrate === 'number' || typeof props.bitrate === 'undefined', 'bitrate must be a number or undefined');
  t.is(Math.round(props.duration ?? 0), 5);
}

const testCoverAndLyrics = (ext: string) => (t: ExecutionContext) => {
  const result = Medley.getCoverAndLyrics(`${__dirname}/middlec.${ext}`);

  t.assert(typeof result === 'object', 'Medley.getCoverAndLyrics must return an object');
  t.is(result.coverMimeType, 'image/jpeg');
  t.true(Buffer.isBuffer(result.cover));
  t.is(result.cover.byteLength, 4856);
  t.is(result.lyrics, 'middle c');
}

for (const { ext, sampleRate } of middlec) {
  test.serial(`Audio Properties: middlec.${ext}`, testAudioProperties(ext, sampleRate));
}

for (const { ext } of middlec) {
  test.serial(`Reading Cover and Lyrics: middlec.${ext}`, testCoverAndLyrics(ext));
}

test('Null Audio Device playback', t => {
  const { medley, queue } = createMedley({ skipDeviceScanning: true });

  t.is(medley.constructor, Medley, `${Medley.name} instance expected`);

  t.true(
    medley.setAudioDevice({ type: 'Null', device: 'Null Device' }),
    'Null audio device'
  );

  queue.add(tracks[0]);
  t.true(medley.play());

  const sampleRate = 48_000;
  const playDuration = 2;

  t.timeout(1000 * (playDuration + 5));

  return new Promise(async (resolve) => {
    let started = false;
    let count = 0;

    const { stream, id } = await medley.requestAudioStream({ format: 'Int16LE', sampleRate });
    stream.on('data', (data: Buffer) => {
      if (started || data.some(v => v !== 0)) {
        started = true;
        count += data.length / 2 / 2;

        if (count >= sampleRate * playDuration) {
          medley.deleteAudioStream(id);
          resolve();
        }
      }
    });
  });
})

// The audio streams below share one engine on the null device, it runs in real time
let shared: ReturnType<typeof createMedley>['medley'] | undefined;

const getPlayingMedley = () => {
  if (!shared) {
    const { medley, queue } = createMedley({ skipDeviceScanning: true });

    medley.setAudioDevice({ type: 'Null', device: 'Null Device' });

    for (let i = 0; i < 3; i++) {
      queue.add(tracks[0]);
    }

    medley.play();
    shared = medley;
  }

  return shared;
}

test.after.always(() => {
  shared?.stop(false);
});

// Internal native call, the number of samples that wait in the ring buffer of a stream
const getSamplesReady = (medley: object, id: number) => (medley as any)['*$reqAudio$getSamplesReady'](id) as number;

const countTimeouts = () => process.getActiveResourcesInfo().filter(resource => resource === 'Timeout').length;

test.serial('Resampled audio stream keeps its sample rate', async t => {
  t.timeout(15_000);

  const medley = getPlayingMedley();

  const a = await medley.requestAudioStream({ format: 'Int16LE', sampleRate: 48_000 });
  const b = await medley.requestAudioStream({ format: 'Int16LE', sampleRate: 44_100 });

  let framesA = 0;
  let framesB = 0;

  a.stream.on('data', (data: Buffer) => { framesA += data.length / 2 / 2; });
  b.stream.on('data', (data: Buffer) => { framesB += data.length / 2 / 2; });

  await sleep(3000);

  medley.deleteAudioStream(a.id);
  medley.deleteAudioStream(b.id);

  t.true(framesA > 0 && framesB > 0, 'Both streams must deliver audio');

  const ratio = framesA / framesB;
  const expected = 48_000 / 44_100;

  t.true(Math.abs(ratio / expected - 1) < 0.01, `Frames ratio ${ratio}, expected ${expected}`);
});

test.serial('A stalled audio stream skips its stale backlog', async t => {
  t.timeout(10_000);

  const medley = getPlayingMedley();

  const { id, stream } = await medley.requestAudioStream({ format: 'Int16LE', sampleRate: 44_100 });

  // Nobody reads the stream, so its ring buffer fills up and overflows
  await sleep(1000);
  const stalled = getSamplesReady(medley, id);

  stream.on('data', () => {});
  await sleep(200);
  const resumed = getSamplesReady(medley, id);

  medley.deleteAudioStream(id);

  t.true(stalled > 4000, `The ring buffer should be nearly full while stalled, got ${stalled} samples`);
  t.true(resumed < 4000, `The backlog should be skipped after reading resumes, got ${resumed} samples`);
});

test.serial('A disposed audio stream stops polling and reports no latency', async t => {
  t.timeout(10_000);

  const medley = getPlayingMedley();
  const before = countTimeouts();

  const { id, stream, getLatency } = await medley.requestAudioStream({ format: 'Int16LE', sampleRate: 44_100 });
  stream.on('data', () => {});

  await sleep(300);
  medley.deleteAudioStream(id);
  await sleep(500);

  t.is(getLatency(), 0);
  t.true(countTimeouts() <= before, 'The polling timer must not stay behind');
});

test.serial('Audio streams can be created and disposed while playing', async t => {
  t.timeout(15_000);

  const medley = getPlayingMedley();
  const end = Date.now() + 3000;

  let created = 0;

  const worker = async () => {
    while (Date.now() < end) {
      const { id, stream } = await medley.requestAudioStream({ format: 'FloatLE', sampleRate: 48_000 });
      stream.on('data', () => {});

      await sleep(Math.random() * 20);

      medley.deleteAudioStream(id);
      created++;
    }
  }

  await t.notThrowsAsync(Promise.all([worker(), worker(), worker(), worker()]));
  t.true(created > 0);
});

test.serial('Rejects a sample rate that cannot be resampled', async t => {
  t.timeout(10_000);

  const medley = getPlayingMedley();

  for (const sampleRate of [0, -1, NaN, Infinity, 1e9]) {
    await t.throwsAsync(
      medley.requestAudioStream({ format: 'Int16LE', sampleRate }),
      { message: /Invalid sampleRate/ },
      `sampleRate: ${sampleRate}`
    );
  }

  const { id } = await medley.requestAudioStream({ format: 'Int16LE', sampleRate: 48_000 });
  t.true(medley.deleteAudioStream(id));
});

