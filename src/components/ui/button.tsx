import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-[color:var(--lg-fill)] focus-visible:ring-[color:var(--lg-fill)] focus-visible:ring-[3px] aria-invalid:ring-[color:var(--lg-destructive)] aria-invalid:border-[color:var(--lg-destructive)]",
  {
    variants: {
      variant: {
        default: "bg-[color:var(--lg-field-glass)] text-[color:var(--lg-foreground)] hover:bg-[color:var(--lg-field-glass-active)]",
        destructive:
          "bg-[color:var(--lg-destructive)] text-white hover:brightness-95",
        outline:
          "border border-[color:var(--lg-surface-edge)] bg-[color:var(--lg-field-glass)] shadow-xs hover:bg-[color:var(--lg-field-glass-active)] hover:text-[color:var(--lg-foreground)]",
        secondary:
          "bg-[color:var(--lg-within)] text-[color:var(--lg-foreground)] hover:bg-[color:var(--lg-selection)]",
        ghost:
          "hover:bg-[color:var(--lg-hover)] hover:text-[color:var(--lg-foreground)]",
        link: "text-[color:var(--lg-fill)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
