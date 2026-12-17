import { createHash } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { TypedEmitter } from 'tiny-typed-emitter';

import { createLogger, type Logger } from '../../logging';

import { StemBusyError, StemCancelledError, StemClient, StemDisconnectedError, type StemEndpoint, type StemJobResult, type StemRun } from './client';
import type { JobPriority } from './protocol';
import { toStemStatus, type StemStatus, type StemTrack, type StemVariation, type TrackStem } from './types';

const OUTPUT_FILE = 'no_vocals.mp3';

const DEFAULT_JOB_TIMEOUT = 5 * 60_000;

const SWEEP_INTERVAL = 10_000;

export type StemPoolOptions = {
  /**
   * The stemia servers, each of them separates one track at a time
   */
  endpoints: StemEndpoint[];

  /**
   * Where the stems are kept, one folder per track. Stale folders of earlier runs are removed on start.
   * Must not be shared with another radio, they would overwrite each other
   */
  workingDir: string;

  /**
   * A stem is only worth having if the track is going to be heard for at least this long once the stem is ready, in seconds
   */
  minRemainingSeconds: number;

  /**
   * Number of finished stems to keep, the least recently used ones are evicted first
   */
  maxCacheEntries: number;

  /**
   * Hard limit in milliseconds for a job to finish, a backstop for jobs that are never cancelled
   * @default 300000
   */
  jobTimeout?: number;
}

export type StemPoolEvents = {
  /**
   * At least one stemia server is connected
   */
  connected: () => void;
  /**
   * No stemia server is connected
   */
  disconnected: () => void;
  ready: (path: string, variations: Record<string, StemVariation>) => void;
  failed: (path: string, error: string) => void;
  /**
   * The status of a stem has changed, or the job has got further.
   * `status` is `undefined` when the stem is gone: cancelled, timed out or evicted.
   * `progress` is the percentage of the separation, it comes with `processing` only, and is left out while the server does not know it
   */
  statusUpdate: (track: StemTrack, status: StemStatus | undefined, progress?: number) => void;
}

type Entry = {
  id: string;
  stem: TrackStem;
  priority: JobPriority;
  lastUsed: number;
  /**
   * Submission order, jobs of the same priority are taken in this order
   */
  seq: number;
  /**
   * Who wants the stem, and until when, if the stem is of no use after some time.
   * The job is only cancelled when nobody wants it anymore
   */
  owners: Map<string, number | undefined>;
  queuedAt: number;
  deadline: number;
  run?: StemRun;
  startedAt?: number;
  client?: StemClient;
}

const seconds = (ms: number) => (ms / 1000).toFixed(1) + 's';

const trackIdOf = (path: string) => createHash('sha1').update(path).digest('hex');

const TRACK_ID_FOLDER = /^[0-9a-f]{40}$/;

/**
 * Pool of stemia servers.
 *
 * Waiting jobs are kept here, a server takes the next one whenever it is idle (pull),
 * so faster servers naturally take more work and a job is never stuck behind a slow server.
 */
export class StemPool extends TypedEmitter<StemPoolEvents> {
  readonly #logger: Logger;

  readonly #clients: StemClient[];

  /**
   * Keyed by the track file path
   */
  readonly #entries = new Map<string, Entry>();

  /**
   * Track id -> path, it lives as long as the entry does
   */
  readonly #paths = new Map<string, string>();

  readonly #guards = new Set<() => Iterable<string>>();

  #seq = 0;
  #sweepTimer?: NodeJS.Timeout;
  #stopped = true;
  #wasConnected = false;

  constructor(readonly options: StemPoolOptions) {
    super();
    this.#logger = createLogger({ name: 'stem-pool' });

    this.#clients = options.endpoints.map((endpoint) => {
      const client = new StemClient(endpoint);

      client.on('connected', this.#updateConnected);
      client.on('disconnected', this.#updateConnected);
      client.on('idle', () => this.#dispatch());

      return client;
    });
  }

  /**
   * At least one compatible stemia server is connected
   */
  get connected() {
    return this.#clients.some((c) => c.connected);
  }

  async start() {
    if (!this.#stopped) {
      return;
    }

    this.#stopped = false;

    await mkdir(this.options.workingDir, { recursive: true });

    // Only the folders of this pool, the directory may hold anything else
    for (const name of await readdir(this.options.workingDir)) {
      if (TRACK_ID_FOLDER.test(name)) {
        await rm(join(this.options.workingDir, name), { recursive: true, force: true });
      }
    }

    this.#sweepTimer = setInterval(() => this.#sweep(), SWEEP_INTERVAL);

    for (const client of this.#clients) {
      client.start();
    }
  }

  stop() {
    this.#stopped = true;

    clearInterval(this.#sweepTimer);

    for (const path of [...this.#entries.keys()]) {
      this.#discard(path);
    }

    for (const client of this.#clients) {
      client.stop();
    }
  }

  /**
   * Get the stem of a track, also marks it as recently used
   */
  get(path: string): TrackStem | undefined {
    const entry = this.#entries.get(path);

    if (entry) {
      entry.lastUsed = Date.now();
    }

    return entry?.stem;
  }

  /**
   * Status of the stem of a track, by its file path or track id. It does not count as a use of the stem
   */
  status(by: { path: string } | { id: string }): StemStatus | undefined {
    const path = 'path' in by ? by.path : this.#paths.get(by.id);
    const entry = path === undefined ? undefined : this.#entries.get(path);

    return entry && toStemStatus(entry.stem);
  }

  /**
   * Request a stem for a track, an existing busy or ready stem is reused
   * @param owner Who wants the stem, the job is only cancelled when all of its owners have cancelled
   */
  submit(track: StemTrack, priority: JobPriority, owner: string): TrackStem {
    const { id, path } = track;
    const existing = this.#entries.get(path);

    if (existing && existing.stem.status !== 'error') {
      existing.lastUsed = Date.now();
      this.#logger.debug('Stem reused, %s, %d owners: %s', existing.stem.status, existing.owners.size + (existing.owners.has(owner) ? 0 : 1), path);

      // A new owner is not bound by the expiry of the others
      existing.owners.set(owner, undefined);

      if (priority === 'high' && existing.priority !== 'high' && existing.stem.status === 'pending' && !existing.run) {
        existing.priority = priority;
        this.#logger.debug('Stem made high priority: %s', path);
      }

      return existing.stem;
    }

    if (existing) {
      this.#discard(path);
    }

    const entry: Entry = {
      id,
      stem: { status: 'pending' },
      priority,
      lastUsed: Date.now(),
      seq: this.#seq++,
      owners: new Map([[owner, undefined]]),
      queuedAt: Date.now(),
      deadline: Date.now() + (this.options.jobTimeout ?? DEFAULT_JOB_TIMEOUT)
    };

    this.#entries.set(path, entry);
    this.#paths.set(id, path);

    this.#logger.debug(
      'Stem queued: %s (%s priority, %d waiting, %d of %d servers idle)',
      path,
      priority,
      this.#waiting().length,
      this.#clients.filter((c) => c.idle).length,
      this.#clients.length
    );

    this.#notify(path, entry);
    this.#dispatch();

    return entry.stem;
  }

  /**
   * Say that the owner does not want the stem anymore, a job which is not yet finished is cancelled once nobody wants it
   */
  cancel(path: string, owner: string) {
    const entry = this.#entries.get(path);

    if (!entry || (entry.stem.status !== 'pending' && entry.stem.status !== 'processing')) {
      return;
    }

    entry.owners.delete(owner);

    if (entry.owners.size > 0) {
      this.#logger.debug('Stem still wanted by %d owners: %s', entry.owners.size, path);
      return;
    }

    this.#logger.info('Stem cancelled, %s: %s', entry.stem.status, path);
    this.#discard(path);
  }

  /**
   * The owner has no use of the stem after the given time, if it is still not ready by then, it counts as cancelled by the owner
   * @param at Timestamp in milliseconds
   */
  expire(path: string, owner: string, at: number) {
    const entry = this.#entries.get(path);

    if (!entry || !entry.owners.has(owner) || (entry.stem.status !== 'pending' && entry.stem.status !== 'processing')) {
      return;
    }

    if (at <= Date.now()) {
      this.#logger.info('Stem is too late to be of any use, %s: %s', entry.stem.status, path);
      this.cancel(path, owner);
      return;
    }

    entry.owners.set(owner, at);
  }

  /**
   * Register a provider of the track paths which are in use, such as the playing, queued or requested ones.
   * Their stems are never evicted, so the cache may exceed `maxCacheEntries` while many of them are in use.
   * @returns A function to unregister the provider
   */
  protect(provider: () => Iterable<string>) {
    this.#guards.add(provider);
    return () => this.#guards.delete(provider);
  }

  #updateConnected = () => {
    const connected = this.connected;

    if (connected !== this.#wasConnected) {
      this.#wasConnected = connected;

      this.#logger.info(
        'Stem service %s, %d of %d servers connected',
        connected ? 'available' : 'unavailable',
        this.#clients.filter((c) => c.connected).length,
        this.#clients.length
      );

      this.emit(connected ? 'connected' : 'disconnected');
    }
  }

  #outputFile(path: string) {
    return join(this.options.workingDir, trackIdOf(path), OUTPUT_FILE);
  }

  /**
   * Give waiting jobs to idle servers, high priority first, then in the order of submission.
   * Servers on a GPU are preferred
   */
  #dispatch() {
    if (this.#stopped) {
      return;
    }

    const idle = this.#clients
      .filter((c) => c.idle)
      .sort((a, b) => Number(b.device === 'gpu') - Number(a.device === 'gpu'));

    if (idle.length === 0) {
      return;
    }

    const waiting = this.#waiting();

    for (const client of idle) {
      const next = waiting.shift();

      if (!next) {
        break;
      }

      this.#run(client, ...next);
    }
  }

  /**
   * Jobs which are not given to any server, high priority first, then in the order of submission
   */
  #waiting() {
    return [...this.#entries]
      .filter(([, e]) => e.stem.status === 'pending' && e.run === undefined)
      .sort(([, a], [, b]) => (Number(b.priority === 'high') - Number(a.priority === 'high')) || (a.seq - b.seq));
  }

  #run(client: StemClient, path: string, entry: Entry) {
    let lastStage: string | undefined;
    // `null` = nothing reported yet in this stage
    let lastProgress: number | undefined | null = null;

    const run = client.run(
      { path, trackId: entry.id, priority: entry.priority, outputFile: this.#outputFile(path) },
      (stage, progress) => {
        // The server reports the stage repeatedly while it works, only a change is worth logging
        if (stage !== lastStage) {
          lastStage = stage;
          lastProgress = null;
          this.#logger.debug('Stem %s on %s: %s', stage, client.endpoint, path);
        }

        if (stage === 'separating' && entry.stem.status === 'pending') {
          entry.stem = { status: 'processing' };
          this.#notify(path, entry);
        }

        // The start and the end of a chunk report the same value
        if (progress !== lastProgress) {
          lastProgress = progress;
          this.emit('statusUpdate', { id: entry.id, path }, 'processing', progress);
        }
      }
    );

    entry.run = run;
    entry.client = client;
    entry.startedAt = Date.now();

    this.#logger.info(
      'Stem job started on %s (%s): %s, waited %s',
      client.endpoint,
      client.device,
      path,
      seconds(entry.startedAt - entry.queuedAt)
    );

    run.result.then(
      (result) => this.#finish(path, entry, result),
      (error: Error) => this.#settle(path, entry, error)
    );
  }

  #settle(path: string, entry: Entry, error: Error) {
    if (this.#entries.get(path) !== entry || error instanceof StemCancelledError) {
      return;
    }

    if (error instanceof StemDisconnectedError || error instanceof StemBusyError) {
      // Lost the server, or it was taken by another client, the job goes back to the queue, to be taken by an idle server
      if (error instanceof StemBusyError) {
        this.#logger.info('Stem job refused, %s is busy, queued again: %s', entry.client?.endpoint, path);
      }
      else {
        this.#logger.warn('Lost %s during the job, queued again: %s', entry.client?.endpoint, path);
      }

      entry.run = undefined;
      entry.client = undefined;

      if (entry.stem.status === 'processing') {
        entry.stem = { status: 'pending' };
        this.#notify(path, entry);
      }

      this.#dispatch();
      return;
    }

    this.#fail(path, entry, error.message);
  }

  #finish(path: string, entry: Entry, result: StemJobResult) {
    if (this.#entries.get(path) !== entry) {
      return;
    }

    const variations = {
      noVocals: { path: this.#outputFile(path), offsetSeconds: result.offsetSeconds, gainDb: result.gainDb }
    };

    entry.stem = { status: 'done', variations };
    entry.run = undefined;
    entry.lastUsed = Date.now();

    const now = Date.now();

    this.#logger.info(
      'Stem ready: %s (%s in total, %s on %s, offset=%ss, gain=%sdB)',
      path,
      seconds(now - entry.queuedAt),
      seconds(now - (entry.startedAt ?? entry.queuedAt)),
      entry.client?.endpoint,
      result.offsetSeconds.toFixed(3),
      result.gainDb.toFixed(2)
    );

    entry.client = undefined;
    this.#notify(path, entry);
    this.emit('ready', path, variations);

    this.#evict(path);
  }

  #fail(path: string, entry: Entry, error: string) {
    this.#logger.error('Stem failed on %s: %s: %s', entry.client?.endpoint ?? 'no server', path, error);

    this.#release(path, entry);
    entry.stem = { status: 'error', error };

    this.#notify(path, entry);
    this.emit('failed', path, error);
  }

  #sweep() {
    const now = Date.now();

    for (const [path, entry] of this.#entries) {
      if (entry.stem.status !== 'pending' && entry.stem.status !== 'processing') {
        continue;
      }

      for (const [owner, at] of entry.owners) {
        if (at !== undefined && now > at) {
          this.expire(path, owner, at);
        }
      }

      if (!this.#entries.has(path)) {
        continue;
      }

      if (now > entry.deadline) {
        this.#logger.warn('Stem timed out after %s, %s: %s', seconds(now - entry.queuedAt), entry.stem.status, path);
        this.#discard(path);
        this.emit('failed', path, 'Timed out');
      }
    }
  }

  /**
   * Stop all activities of an entry and delete its files
   */
  #release(path: string, entry: Entry) {
    entry.run?.cancel();
    entry.run = undefined;

    rm(join(this.options.workingDir, trackIdOf(path)), { recursive: true, force: true }).catch(() => {});
  }

  #discard(path: string) {
    const entry = this.#entries.get(path);

    if (entry) {
      this.#release(path, entry);
      this.#entries.delete(path);
      this.#paths.delete(entry.id);

      this.emit('statusUpdate', { id: entry.id, path }, undefined);
    }
  }

  #notify(path: string, entry: Entry) {
    this.emit('statusUpdate', { id: entry.id, path }, toStemStatus(entry.stem));
  }

  #evict(keep: string) {
    const ready = [...this.#entries].filter(([, e]) => e.stem.status === 'done');
    let excess = ready.length - this.options.maxCacheEntries;

    if (excess <= 0) {
      return;
    }

    const inUse = new Set<string>();

    for (const guard of this.#guards) {
      for (const path of guard()) {
        inUse.add(path);
      }
    }

    const candidates = ready
      .filter(([path]) => path !== keep && !inUse.has(path))
      .sort(([, a], [, b]) => a.lastUsed - b.lastUsed);

    for (const [path] of candidates) {
      if (excess-- <= 0) {
        break;
      }

      this.#logger.info('Stem evicted: %s (%d cached, up to %d)', path, ready.length - 1, this.options.maxCacheEntries);
      this.#discard(path);
    }
  }
}
