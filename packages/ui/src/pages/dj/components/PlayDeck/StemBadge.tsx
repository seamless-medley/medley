import React from "react";
import { Tooltip } from "@mantine/core";
import type { Deck } from "@seamless-medley/remote";

import classes from './StemBadge.module.css';

type StemStatus = NonNullable<Deck['stem']>;

export type StemBadgeProps = {
  status?: StemStatus;
  /**
   * Percentage 0-100 of the separation, when it is known
   */
  progress?: number;
}

const describe = (status: StemStatus, progress?: number) => {
  switch (status) {
    case 'queued':
      return 'Stem is waiting for a server';
    case 'processing':
      return progress === undefined
        ? 'Stem is being finished'
        : `Stem is being separated, ${progress}%`;
    case 'ready':
      return 'Stem is ready';
    case 'failed':
      return 'Stem failed';
  }
}

export const StemBadge: React.FC<StemBadgeProps> = React.memo(({ status, progress }) => {
  if (!status) {
    return null;
  }

  const processing = status === 'processing';

  return (
    <Tooltip label={describe(status, progress)} position="bottom" withArrow>
      <div className={classes.stemBadge} data-status={status}>
        {processing &&
          <div
            className={classes.fill}
            style={{ '--stem-fill': `${progress ?? 0}%` } as React.CSSProperties}
            data-indeterminate={progress === undefined || undefined}
          />
        }
        <span className={classes.label}>stem</span>
      </div>
    </Tooltip>
  );
});
