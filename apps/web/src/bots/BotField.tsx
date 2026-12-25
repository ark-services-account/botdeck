import type { ReactNode } from "react";

import { Label } from "../components/ui/label";

/** A labelled control with its hint and error. The control points at both by `${id}-hint` and `${id}-error`. */
export function BotField({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string | null | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export const describedBy = (id: string, error: string | null | undefined) =>
  error ? `${id}-error` : `${id}-hint`;
