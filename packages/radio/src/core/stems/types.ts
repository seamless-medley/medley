export type StemVariation = {
  path: string;
  offsetSeconds: number;
  gainDb: number;
}

export type StemStateBusy = {
  status: 'pending' | 'processing';
}

export type StemStateReady = {
  status: 'done';
  variations: Record<string, StemVariation>;
}

export type StemStateFailed = {
  status: 'error';
  error: string;
}

export type TrackStem = StemStateBusy | StemStateReady | StemStateFailed;

/**
 * The track which a stem is made of, `id` is the track id and `path` is the file
 */
export type StemTrack = {
  id: string;
  path: string;
}

/**
 * Status of a stem as it is shown to the listeners
 */
export type StemStatus = 'queued' | 'processing' | 'ready' | 'failed';

export const toStemStatus = (stem: TrackStem): StemStatus => {
  switch (stem.status) {
    case 'pending': return 'queued';
    case 'processing': return 'processing';
    case 'done': return 'ready';
    case 'error': return 'failed';
  }
}
