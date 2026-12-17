import React from "react";
import classes from './ToggleButton.module.css';

export type ToggleButtonProps = {
  active?: boolean;
  /** A number is in pixels, a string is any CSS length */
  size: number | string;
  /** Any CSS color */
  color?: string;
  onClick?: () => void;
  className?: string;
}

export const ToggleButton: React.FC<ToggleButtonProps> = ({
  active = false,
  size,
  color = 'red',
  onClick,
  className
}) => {
  const cls = [
    classes.btn,
    active && classes.active,
    onClick && classes.clickable,
    className
  ].filter(Boolean).join(' ');

  return (
    <div
      className={cls}
      style={{
        '--size': typeof size === 'number' ? `${size}px` : size,
        '--color': color
      } as React.CSSProperties}
      onClick={onClick}
      onContextMenu={e => e.preventDefault()}
    />
  );
}
