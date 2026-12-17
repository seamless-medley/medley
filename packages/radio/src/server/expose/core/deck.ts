import type { Writable } from "type-fest";
import type { DeckIndex, DeckPositions } from "@seamless-medley/medley";

import type { Deck, DeckInfo, DeckInfoWithPositions, Exposable, Notify } from "@seamless-medley/remote";

import {
  Station,
  type StationEvents,
  type DeckInfo as CoreDeckInfo,
  type DeckInfoWithPositions as CoreDeckInfoWithPositions
} from "../../../core";

import { toRemoteTrackPlay } from "./track";

export const toRemoteDeckInfo = async ({ trackPlay, active, playing }: CoreDeckInfo): Promise<DeckInfo> => ({
  trackPlay: trackPlay ? await toRemoteTrackPlay(trackPlay) : undefined,
  active,
  playing
});

export const toRemoteDeckInfoWithPositions = async (p: CoreDeckInfoWithPositions): Promise<DeckInfoWithPositions> => ({
  ...await toRemoteDeckInfo(p),
  positions: p.positions
})

export class ExposedDeck implements Exposable<Deck> {
  $Exposing:  Writable<Deck> = {
    active: false,
    playing: false,
    cp: 0,
    duration: 0,
    first: 0,
    last: 0,
    leading: 0,
    trailing: 0,
    cuePoint: 0,
    transitionStart: 0,
    transitionEnd: 0,
    stem: undefined,
    stemProgress: undefined,
    trackPlay: (() => undefined) as any // A fake getter, just to force register this virtual object
  };

  $Kind = 'deck';

  notify!: Notify<Deck>;

  constructor(station: Station, deckIndex: DeckIndex) {
    this.#station = station;
    this.#deckIndex = deckIndex;

    this.#station.on('deckLoaded', this.#onDeckLoaded);
    this.#station.on('deckUnloaded', this.#onDeckUnloaded);
    this.#station.on('deckStarted', this.#onDeckStarted);
    this.#station.on('deckActive', this.#onDeckActive);
    this.#station.on('stemStatusUpdate', this.#onStemStatusUpdate);

    this.getDeckInfo().then(info => this.#update(info));

    this.#timer = setInterval(() => this.#updatePositions(this.#station.getDeckPositions(this.#deckIndex)), 1000 / 30);
  }

  dispose() {
    clearInterval(this.#timer);

    this.#station.off('deckLoaded', this.#onDeckLoaded);
    this.#station.off('deckUnloaded', this.#onDeckUnloaded);
    this.#station.off('deckStarted', this.#onDeckStarted);
    this.#station.off('deckActive', this.#onDeckActive);
    this.#station.off('stemStatusUpdate', this.#onStemStatusUpdate);
  }

  #station: Station;

  #deckIndex: DeckIndex;

  #timer: NodeJS.Timeout;

  get #deck() {
    return this.$Exposing;
  }

  get active() {
    return this.#deck.active;
  }

  get playing() {
    return this.#deck.playing;
  }

  get cp() {
    return this.#deck.cp;
  }

  get trackPlay() {
    return this.#deck.trackPlay;
  }

  get stem() {
    return this.#deck.stem;
  }

  get stemProgress() {
    return this.#deck.stemProgress;
  }

  get duration() {
    return this.#deck.duration;
  }

  get first() {
    return this.#deck.first;
  }

  get last() {
    return this.#deck.last;
  }

  get leading() {
    return this.#deck.leading;
  }

  get trailing() {
    return this.#deck.trailing;
  }

  get cuePoint() {
    return this.#deck.cuePoint;
  }

  get transitionStart() {
    return this.#deck.transitionStart;
  }

  get transitionEnd() {
    return this.#deck.transitionEnd;
  }

  #update(info: DeckInfoWithPositions) {
    const { active, playing, positions, trackPlay } = info;

    this.#deck.active = active;
    this.#deck.playing = playing;
    this.#deck.trackPlay = trackPlay;
    this.#deck.stem = trackPlay ? this.#station.getStemStatus({ id: trackPlay.track.id }) : undefined;

    const sameTrack = trackPlay !== undefined && trackPlay.track.id === this.#deck.trackPlay?.track.id;
    if (!sameTrack || this.#deck.stem !== 'processing') {
      this.#deck.stemProgress = undefined;
    }

    this.#updatePositions(positions);
  }

  #updatePositions(positions: DeckPositions) {
    this.#deck.cp = positions.current ?? 0;
    this.#deck.duration = positions.duration;
    this.#deck.first = positions.first;
    this.#deck.last = positions.last;
    this.#deck.leading = positions.leading;
    this.#deck.trailing = positions.trailing;
    this.#deck.cuePoint = positions.cuePoint;
    this.#deck.transitionStart = positions.transitionStart;
    this.#deck.transitionEnd = positions.transitionEnd;
  }

  #onStemStatusUpdate: StationEvents['stemStatusUpdate'] = ({ id }, status, progress) => {
    if (id !== this.#deck.trackPlay?.track.id) {
      return;
    }

    if (status !== this.#deck.stem) {
      this.#deck.stem = status;
    }

    if (status === 'processing') {
      const percent = progress !== undefined ? Math.round(progress) : undefined;

      if (percent !== this.#deck.stemProgress) {
        this.#deck.stemProgress = percent;
      }
    }
  }

  #onDeckLoaded: StationEvents['deckLoaded'] = async (deckIndex: number) => {
    if (deckIndex === this.#deckIndex) {
      this.#update(await this.getDeckInfo());
    }
  }

  // There is nothing to wait for, an unloaded deck is empty.
  // Building the info asynchronously would let a slower, earlier update bring the unloaded track back
  #onDeckUnloaded: StationEvents['deckUnloaded'] = async (deckIndex: number) => {
    if (deckIndex === this.#deckIndex) {
      this.#update({
        trackPlay: undefined,
        active: false,
        playing: false,
        positions: this.#station.getDeckPositions(this.#deckIndex)
      });
    }
  }

  #onDeckStarted: StationEvents['deckStarted'] = async (deckIndex: number) => {
    if (deckIndex === this.#deckIndex) {
      this.#update(await this.getDeckInfo());
    }
  }

  #onDeckActive: StationEvents['deckActive'] = async (deckIndex) => {
    if (deckIndex === this.#deckIndex) {
      this.#update(await this.getDeckInfo());
    }
  }

  getDeckInfo(): Promise<DeckInfoWithPositions> {
    return toRemoteDeckInfoWithPositions(
      this.#station.getDeckInfo(this.#deckIndex)
    )
  }
}
