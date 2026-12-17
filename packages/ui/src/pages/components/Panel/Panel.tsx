import React from "react";
import { Box, BoxProps, Flex, FlexProps } from "@mantine/core";
import clsx from "clsx";
import { OverlayScrollbarsComponent } from "overlayscrollbars-react";
import classes from './Panel.module.css';

export type PanelHeaderOptions = BoxProps & {
  caption: string;
}

export type PanelProps = FlexProps & {
  orientation?: 'horizontal' | 'vertical';
  header?: string | PanelHeaderOptions;
  borders?: Partial<Record<'left' | 'top' | 'right' | 'bottom', boolean>>;
  innerWidth?: FlexProps['w'];
  innerHeight?: FlexProps['h'];
}

export const Panel: React.FC<PanelProps> = ({ className, children, direction = 'column', orientation, header, borders, w, h, miw, maw, mih, mah, innerWidth, innerHeight, flex, ...props }) => {
  const caption = typeof header === 'string' ? header : header?.caption;
  const { caption: _, className: headerClassName, ...headerProps } = typeof header === 'object' ? header : {};

  const wh = {
    w: orientation !== 'vertical' ? `calc(${w} + 1lh)` : w,
    h: orientation === 'vertical' ? `calc(${h} + 1lh)` : h
  }

  return (
    <Flex
      className={classes.panel}
      data-orientation={orientation}
      data-border-left={borders?.left}
      data-border-top={borders?.top}
      data-border-right={borders?.right}
      data-border-bottom={borders?.bottom}
      {...{ ...wh, miw, maw, mih, mah, flex }}
    >
      {header &&
        <Box className={clsx(classes.header, headerClassName)} {...headerProps}>
          {caption}
        </Box>
      }
      <Flex
        className={clsx(classes.content, className)}
        direction={direction} {...props}
        w={(innerWidth ?? w)?.toString()?.replace('%', 'cqw')}
        h={innerHeight ?? h}
      >
        {children}
      </Flex>
    </Flex>
  )
}

export type PanelListProps = PanelProps & {
  classNames?: Partial<Record<'root' | 'list', string>>;
}

export const PanelList: React.FC<PanelListProps> = ({ children, className, classNames, ...props }) => {
  return (
    <Panel className={clsx(className, classNames?.root)} {...props}>
      <OverlayScrollbarsComponent>
        <Flex className={clsx(classes.listPanel, classNames?.list)}>
          {children}
        </Flex>
      </OverlayScrollbarsComponent>
    </Panel>
  );
}
