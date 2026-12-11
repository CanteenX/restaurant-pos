import * as React from "react"

import { cn } from "../lib/utils"

function Card({
  className,
  size = "default",
  appearance = "pos",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm"; appearance?: "pos" | "control" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn(
        "group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl",
        appearance === "control" ? "border border-border shadow-xs [--card-spacing:--spacing(5)] data-[size=sm]:[--card-spacing:--spacing(4)]" : "ring-1 ring-foreground/10 [--card-spacing:--spacing(4)] data-[size=sm]:[--card-spacing:--spacing(3)]",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, appearance = "pos", ...props }: React.ComponentProps<"div"> & { appearance?: "pos" | "control" }) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "font-heading text-base leading-snug group-data-[size=sm]/card:text-sm",
        appearance === "control" ? "font-semibold tracking-tight" : "font-medium",
        className
      )}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-(--card-spacing)", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-xl border-t bg-muted/50 p-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

function ControlCard(props: Omit<React.ComponentProps<typeof Card>, "appearance">) {
  return <Card {...props} appearance="control" />
}

function ControlCardTitle(props: React.ComponentProps<"div">) {
  return <CardTitle {...props} appearance="control" />
}

export {
  ControlCard,
  ControlCardTitle,
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
