import type { ConditionalPick, Jsonifiable, Simplify, Writable } from "type-fest";
import type { DeckPositions } from "@seamless-medley/medley";

import type { DeckInfo as CoreDeckInfo, StemStatus } from "@seamless-medley/radio";

import type { TrackKind, TrackPlay } from "./track";

export type DeckInfo = Simplify<Writable<
  ConditionalPick<CoreDeckInfo, Jsonifiable | undefined> & {
    trackPlay?: TrackPlay
  }
>>;

export type DeckInfoWithPositions = DeckInfo & {
  positions: DeckPositions;
}

export type DeckPositionsWithTrackKind = DeckPositions & {
  kind?: TrackKind;
}

export interface Deck extends Omit<DeckPositions, 'current'> {
  readonly active: boolean;

  readonly playing: boolean;

  readonly trackPlay?: TrackPlay;

  /**
   * Status of the stem of the track in this deck, `undefined` when there is none
   */
  readonly stem?: StemStatus;

  /**
   * Whole percentage, 0-100, of the separation of the stem while it is being made.
   * `undefined` when the server does not tell, or when there is no separation going on
   */
  readonly stemProgress?: number;
  /**
   * Shorthand for current position
   */
  readonly cp: number;
}
