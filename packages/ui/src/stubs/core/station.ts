import { noop } from "lodash";
import { StubOf } from "@ui/stubs";
import type { Station } from "@seamless-medley/remote";

class StubbingStation {
  id = undefined as any;

  name = undefined as any;
  description = undefined as any;

  playing = undefined as any;
  paused = undefined as any;

  playState = undefined as any;
  activeDeck = undefined as any;
  audienceCount = undefined as any;

  currentCollection = undefined as any;
  currentProfile = undefined as any;
  currentCrate = undefined as any;
  requestsCount = undefined as any;
  historyCount = undefined as any;
  stemConfigured = undefined as any;
  stemAvailable = undefined as any;
  stemEnabled = undefined as any;
  stemMix = undefined as any;

  profiles = undefined as any;

  start = noop as any;
  pause = noop as any;
  skip = noop as any;

  getDeckPositions = noop as any;
  getDeckInfo = noop as any;

  getCollections = noop as any;

  changeProfile = noop as any;
  changePlaySequence = noop as any;
  createRequestView = noop as any;
  createHistoryView = noop as any;
  trackHistory = noop as any;
}

export const StubStation = StubOf<Station>(StubbingStation);
