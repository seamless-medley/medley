import React, { useId, useMemo, useRef } from "react";
import { clamp } from "lodash";
import classes from './Knob.module.css';

const PI_HALF = Math.PI / 2;
const TAU = Math.PI * 2;

export type KnobProps = {
  /** Current value, 0 - 1 */
  value: number;
  /** Called while dragging and on reset */
  onChange?: (value: number) => void;
  /** Called once when a drag ends or the value is reset */
  onChangeEnd?: (value: number) => void;

  radius?: number;
  trackWidth?: number;
  angleOffset?: number;
  indicator?: {
    width?: number;
    size?: [min: number, max: number];
  };
  /** Where the value arc starts from, 0 - 1 */
  anchor?: number;
  /** Value to go back to on double click, defaults to `anchor` */
  initialValue?: number;
  /** Any CSS color, defaults to the inherited text color */
  color?: string;
  /** Any CSS length, fits the container width when omitted */
  size?: string;
  className?: string;
}

const circleSegment = (cx: number, cy: number, radius: number, a0: number, a1: number) => {
  const [x0, x1] = [a0, a1].map(a => cx + Math.cos(a) * radius);
  const [y0, y1] = [a0, a1].map(a => cy + Math.sin(a) * radius);

  let range = a1 - a0;
  while (range < 0.0) range += TAU;

  return `M${x0.toFixed(3)} ${y0.toFixed(3)}A${radius} ${radius} 0 ${range > Math.PI ? 1 : 0} 1 ${x1.toFixed(3)} ${y1.toFixed(3)}`;
}

export const Knob: React.FC<KnobProps> = ({
  value,
  onChange,
  onChangeEnd,
  radius = 20,
  trackWidth = 1.5,
  angleOffset = Math.PI / 5,
  indicator,
  anchor = 0,
  initialValue,
  color,
  size,
  className
}) => {
  const gradientId = useId();

  const { width: indicatorWidth = 2.5, size: indicatorSize } = indicator ?? {};

  const width = radius * 2;
  const height = radius + Math.ceil(Math.cos(angleOffset) * radius);

  const angleMin = PI_HALF + angleOffset;
  const angleMax = PI_HALF - angleOffset;
  const angleRange = TAU - angleOffset * 2;
  const angleAnchor = angleMin + anchor * angleRange;

  const trackRadius = Math.floor(radius - trackWidth * 0.5);

  const [indicatorMin = 0.3, indicatorMax = 0.6] = indicatorSize ?? [];

  const { trackPath, valuePath, indicatorPath } = useMemo(() => {
    const angleValue = angleMin + clamp(value, 0, 1) * angleRange;

    const from = Math.min(angleValue, angleAnchor);
    const to = Math.max(angleValue, angleAnchor);

    const cos = Math.cos(angleValue) * trackRadius;
    const sin = Math.sin(angleValue) * trackRadius;

    return {
      trackPath: circleSegment(0, 0, trackRadius, angleMin, angleMax),
      valuePath: circleSegment(0, 0, trackRadius, from - 1 / trackRadius, to + 1 / trackRadius),
      indicatorPath: `M${(cos * indicatorMin).toFixed(3)} ${(sin * indicatorMin).toFixed(3)} L${(cos * indicatorMax).toFixed(3)} ${(sin * indicatorMax).toFixed(3)}`
    };
  }, [value, trackRadius, angleMin, angleMax, angleRange, angleAnchor, indicatorMin, indicatorMax]);

  // The latest pointer position and value of the current drag
  const drag = useRef({ prev: [0, 0] as [x: number, y: number], value: 0 });

  const change = (v: number) => onChange?.(clamp(v, 0, 1));

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) {
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { prev: [e.clientX, e.clientY], value };
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
      return;
    }

    const state = drag.current;

    const dx = e.clientX - state.prev[0];
    const dy = e.clientY - state.prev[1];

    let distance = Math.sqrt(dx * dx + dy * dy);
    const yDominant = Math.abs(dy) > Math.abs(dx);

    // Up or right increases, down or left decreases
    if ((yDominant && dy > 0) || (!yDominant && dx < 0)) {
      distance = -distance;
    }

    // Pixels per viewBox unit, so the travel does not depend on the rendered size.
    // The whole range is as long as the track arc, so the indicator moves as far as the pointer does
    const scale = e.currentTarget.getBoundingClientRect().width / width;
    const arcLength = angleRange * trackRadius * scale;

    const next = clamp(state.value + distance / arcLength, 0, 1);

    if (next !== state.value) {
      state.value = next;
      state.prev = [e.clientX, e.clientY];
      change(next);
    }
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      onChangeEnd?.(drag.current.value);
    }
  }

  const onDoubleClick = () => {
    const v = clamp(initialValue ?? anchor, 0, 1);
    onChange?.(v);
    onChangeEnd?.(v);
  }

  return (
    <svg
      className={className ? `${classes.knob} ${className}` : classes.knob}
      viewBox={`0 0 ${width} ${height}`}
      overflow="visible"
      style={{ color, '--knob-size': size } as React.CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={e => e.preventDefault()}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="white" />
          <stop offset="100%" stopColor="black" />
        </linearGradient>
      </defs>

      <g
        fill="none"
        stroke="currentColor"
        strokeLinecap="butt"
        strokeWidth={trackWidth}
        transform={`translate(${radius}, ${radius})`}
        overflow="visible"
      >
        {/* Knob */}
        <circle
          r={radius * 0.6 * 1.1}
          cy={radius * 0.1}
          stroke="none"
          fill="black"
          className={classes.shadow}
        />
        <circle r={radius * 0.6} stroke="none" fill="currentColor" />
        <circle r={radius * 0.6} stroke={`url(#${gradientId})`} strokeOpacity={0.5} fill="none" />

        {/* Track */}
        <path stroke="currentColor" strokeOpacity={1 / 3} d={trackPath} />

        {/* Value */}
        <path d={valuePath} />

        {/* Indicator */}
        <path d={indicatorPath} strokeLinecap="round" stroke="rgba(0,0,0,0.5)" strokeWidth={indicatorWidth} />
      </g>
    </svg>
  );
}
