import type { ComponentProps, ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Field, controlBox } from './Field'
import type { FieldProps } from './Field'

export type InputProps = ComponentProps<'input'> &
  FieldProps & {
    /** A 16px icon inside the left edge — search boxes. */
    leadingIcon?: LucideIcon | undefined
    /** An icon-only button inside the right edge — the password toggle. */
    trailing?: ReactNode
  }

/**
 * A labelled text input. `className` and `ref` land on the `<input>` — the
 * search box's `/` shortcut focuses through the ref. To override the 40px
 * height, use Tailwind's important modifier (`h-9!`).
 */
export function Input({
  label,
  hideLabel,
  hint,
  error,
  leadingIcon: Icon,
  trailing,
  id,
  'aria-describedby': describedBy,
  inputMode,
  className,
  ...rest
}: InputProps) {
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} id={id} describedBy={describedBy}>
      {(control) => {
        const input = (
          <input
            {...rest}
            {...control}
            inputMode={inputMode}
            className={[
              controlBox({ invalid: error !== undefined }),
              'h-10 w-full',
              Icon === undefined ? 'pl-3' : 'pl-9',
              trailing === undefined ? 'pr-3' : 'pr-10',
              inputMode === 'numeric' ? 'tabular-nums' : null,
              className ?? null,
            ]
              .filter((value) => value !== null)
              .join(' ')}
          />
        )

        if (Icon === undefined && trailing === undefined) return input

        return (
          <div className="relative">
            {Icon !== undefined && (
              <Icon
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle"
              />
            )}
            {input}
            {trailing !== undefined && (
              <div className="absolute right-[3px] top-1/2 flex -translate-y-1/2">{trailing}</div>
            )}
          </div>
        )
      }}
    </Field>
  )
}
