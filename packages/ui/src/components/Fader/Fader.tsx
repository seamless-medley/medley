import React, { useMemo, useRef, useState } from "react";
import { clamp } from "lodash";
import classes from './Fader.module.css';

export type FaderProps = {
  value: number;
  /** Value to go back to on double click on the thumb, also drawn as the red mark */
  normalValue?: number;
  min?: number;
  max?: number;
  /** Distance between marks */
  precision?: number;
  onChange?: (value: number) => void;
  className?: string;
}

export const Fader: React.FC<FaderProps> = ({
  value,
  normalValue = 0,
  min = 0,
  max = 1,
  precision = 0.1,
  onChange,
  className
}) => {
  const range = max - min;

  const marks = useMemo(() => {
    const count = Math.floor(range / precision + 1);
    return Array.from({ length: count }, (_, i) => i * precision + min);
  }, [min, range, precision]);

  const faderRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  const lastY = useRef(0);
  const [noAnimation, setNoAnimation] = useState(false);

  const valueFromY = (y: number) => {
    const rect = faderRef.current!.getBoundingClientRect();
    const ratio = 1 - (y - rect.top) / rect.height;
    return min + clamp(ratio, 0, 1) * range;
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) {
      return;
    }

    // Anywhere else than the thumb, jump to the position
    if (e.target !== thumbRef.current) {
      onChange?.(valueFromY(e.clientY - 1));
      return;
    }

    setNoAnimation(true);
    thumbRef.current.setPointerCapture(e.pointerId);
    lastY.current = e.clientY;
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const thumb = thumbRef.current;

    if (!thumb?.hasPointerCapture(e.pointerId)) {
      return;
    }

    const height = faderRef.current!.clientHeight;
    const delta = e.clientY - lastY.current;
    const next = clamp(value - (delta / height) * range, min, max);

    if (next !== value) {
      onChange?.(next);
      lastY.current = e.clientY;
    }
  }

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const thumb = thumbRef.current;

    if (thumb?.hasPointerCapture(e.pointerId)) {
      thumb.releasePointerCapture(e.pointerId);
    }

    setNoAnimation(false);
  }

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === thumbRef.current) {
      onChange?.(normalValue);
    }
  }

  return (
    <div className={className ? `${classes.container} ${className}` : classes.container}>
      <div
        ref={faderRef}
        className={classes.fader}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        <svg className={classes.canvas} overflow="visible">
          {/* Guide */}
          <rect
            className={classes.guide}
            width="0.125em"
            height="calc(100% - 2em + 1.5px)"
            x="calc(50% - 0.0625em)"
            y="calc(1em - 1px)"
            rx="0.0625em"
            ry="0.0625em"
          />

          {/* Marks */}
          <svg className={classes.marks} y="1em" height="100%" overflow="visible">
            <g>
              {marks.map((m) => {
                const y = `calc(${(1 - (m - min) / range) * 100}% - 1em + 1px)`;
                const major = Math.abs(m % 0.5) < 1e-9;
                const cls = Math.abs(m - normalValue) < 1e-9 ? classes.normal : undefined;

                return (
                  <React.Fragment key={m}>
                    <line
                      className={cls}
                      x1={major ? '15%' : '25%'}
                      x2="calc(50% - 0.0625em - 1px)"
                      y1={y}
                      y2={y}
                    />
                    <line
                      className={cls}
                      x1="50%"
                      x2={`calc(${major ? 85 : 75}% - 0.0625em)`}
                      y1={y}
                      y2={y}
                    />
                  </React.Fragment>
                );
              })}
            </g>
          </svg>
        </svg>

        <div
          ref={thumbRef}
          className={noAnimation ? `${classes.thumb} ${classes.noAnimation}` : classes.thumb}
          style={{ top: `calc(${(1 - (value - min) / range) * 100}% - 1em)` }}
          onContextMenu={e => e.preventDefault()}
        />
      </div>
    </div>
  );
}
