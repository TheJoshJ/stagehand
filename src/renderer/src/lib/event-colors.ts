import type * as React from 'react'
import {
  IconCoin,
  IconDiamond,
  IconGift,
  IconHeart,
  IconRepeat,
  IconSparkles,
  IconStar,
  IconTicket,
  IconUsersGroup,
  type Icon
} from '@tabler/icons-react'
import type { StreamEventType } from '@shared/types'

/** Bare glyph per event type (rendered without any background box). */
export const EVENT_ICON: Record<StreamEventType, Icon> = {
  sub: IconStar,
  resub: IconRepeat,
  gift_sub: IconGift,
  raid: IconUsersGroup,
  cheer: IconDiamond,
  redemption: IconTicket,
  follow: IconHeart,
  tip: IconCoin,
  custom: IconSparkles
}

/** Base RGB per event type, used as a transparent wash over the card gray. */
export const EVENT_RGB: Record<StreamEventType, string> = {
  sub: '156, 135, 245', // #9c87f5
  resub: '156, 135, 245',
  gift_sub: '232, 121, 249', // #e879f9
  raid: '200, 50, 50', // #c83232
  cheer: '245, 184, 61', // #f5b83d
  redemption: '56, 189, 248', // #38bdf8
  follow: '52, 211, 153', // #34d399
  tip: '16, 185, 129', // #10b981
  custom: '251, 146, 60' // #fb923c
}

/** CSS custom properties for a tinted event surface (see `.event-tint` usage). */
export function eventTintVars(type: StreamEventType): React.CSSProperties {
  const rgb = EVENT_RGB[type] ?? EVENT_RGB.follow
  return {
    '--tint': `rgba(${rgb}, 0.14)`,
    '--tint-hover': `rgba(${rgb}, 0.19)`,
    '--tint-border': `rgba(${rgb}, 0.24)`,
    '--tint-accent': `rgb(${rgb})`
  } as React.CSSProperties
}
