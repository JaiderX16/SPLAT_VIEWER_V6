import * as React from "react"

import { cn } from "@/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "file:text-[color:var(--lg-foreground)] placeholder:text-[color:var(--lg-placeholder)] selection:bg-[color:var(--lg-selection)] selection:text-[color:var(--lg-foreground)] border-[color:var(--lg-surface-edge)] h-9 w-full min-w-0 rounded-md border bg-[color:var(--lg-field-glass)] px-3 py-1 text-base text-[color:var(--lg-foreground)] shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
        "focus-visible:border-[color:var(--lg-fill)] focus-visible:ring-[color:var(--lg-fill)] focus-visible:ring-[3px]",
        "aria-invalid:ring-[color:var(--lg-destructive)] aria-invalid:border-[color:var(--lg-destructive)]",
        className
      )}
      {...props}
    />
  )
}

export { Input }
