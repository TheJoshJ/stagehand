import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-transparent text-xs font-medium whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,opacity] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/88 active:bg-primary/80',
        outline:
          'border-border bg-card/60 text-foreground hover:border-[#3a3a38] hover:bg-[#222220] active:bg-[#262624]',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/85',
        ghost: 'text-muted-foreground hover:bg-[#222220] hover:text-foreground active:bg-[#262624]',
        subtle: 'bg-[#222220] text-foreground hover:bg-[#2a2a28] active:bg-[#2f2f2d]',
        destructive:
          'bg-destructive/12 text-[#ff7a70] border-destructive/25 hover:bg-destructive/20 hover:border-destructive/40',
        link: 'text-primary underline-offset-4 hover:underline'
      },
      size: {
        default: 'h-8 px-3',
        xs: "h-6 gap-1 rounded-[5px] px-2 text-[11px] [&_svg:not([class*='size-'])]:size-3",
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
