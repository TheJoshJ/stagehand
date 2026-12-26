import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent text-xs font-medium whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,opacity] outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        /** Light fill: the one action to take next. */
        default:
          'bg-secondary text-secondary-foreground hover:bg-secondary/85 active:bg-secondary/75 disabled:border-border disabled:bg-raised disabled:text-muted-foreground disabled:opacity-80',
        /** Go live: the same light fill. Drop this once the OBS panel uses `default`. */
        live: 'bg-secondary text-secondary-foreground hover:bg-secondary/85 active:bg-secondary/75 disabled:border-border disabled:bg-raised disabled:text-muted-foreground disabled:opacity-80',
        outline:
          'border-strong/80 bg-raised text-foreground hover:border-strong hover:bg-hover active:bg-hover',
        ghost: 'text-muted-foreground hover:bg-hover hover:text-foreground active:bg-hover',
        subtle: 'bg-hover text-foreground hover:bg-hover active:bg-hover',
        destructive:
          'border-danger/60 bg-danger/14 text-danger hover:border-danger hover:bg-danger/22 active:bg-danger/26',
        /** The confirm step of something destructive or on air. At rest, use `outline`. */
        warning: 'border-warn/50 bg-warn/15 text-warn hover:bg-warn/22',
        link: 'text-foreground underline underline-offset-4 decoration-muted-foreground/60 hover:decoration-current'
      },
      size: {
        default: 'h-8 px-3',
        xs: "h-6 gap-1 rounded-[5px] px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-7 px-2.5',
        lg: 'h-9 px-4 text-sm',
        icon: 'size-8',
        'icon-xs': "size-6 rounded-[5px] [&_svg:not([class*='size-'])]:size-3.5",
        'icon-sm': 'size-7'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
)

function Button({
  className,
  variant,
  size,
  type = 'button',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      type={type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
