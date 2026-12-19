import { useId } from 'react'
import type { ReactNode, Ref } from 'react'
import { Loader2, Paperclip } from 'lucide-react'
import { Button } from './Button'

export type FilePickerProps = {
  /** The button's visible text. */
  children: ReactNode
  /** Accessible name when the visible text alone is ambiguous. */
  inputLabel?: string | undefined
  accept: string
  maxBytes: number
  isLoading?: boolean | undefined
  disabled?: boolean | undefined
  inputRef?: Ref<HTMLInputElement> | undefined
  onPick: (file: File) => void
  /** The file was over `maxBytes` and was not picked. */
  onTooLarge: () => void
}

/**
 * A label dressed as a secondary button, with the file input inside it and
 * visually hidden: the whole button opens the picker, and the input keeps its
 * accessible name and its keyboard focus.
 */
export function FilePicker({
  children,
  inputLabel,
  accept,
  maxBytes,
  isLoading = false,
  disabled = false,
  inputRef,
  onPick,
  onTooLarge,
}: FilePickerProps) {
  const inputId = useId()

  return (
    <Button
      asChild
      variant="secondary"
      size="sm"
      className="cursor-pointer self-start has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent-600 has-[:focus-visible]:ring-offset-2 has-[:disabled]:pointer-events-none has-[:disabled]:opacity-60"
    >
      <label htmlFor={inputId}>
        <input
          id={inputId}
          ref={inputRef}
          type="file"
          accept={accept}
          disabled={disabled || isLoading}
          aria-label={inputLabel}
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0]
            // Clearing the input is what lets the same file be chosen twice in
            // a row: a change event never fires for an unchanged value.
            event.target.value = ''
            if (!file) return
            // Checked here as well as on the server: an upload over the limit
            // that is going to be rejected anyway should not be sent over a
            // phone's connection first.
            if (file.size > maxBytes) {
              onTooLarge()
              return
            }
            onPick(file)
          }}
        />
        {isLoading ? (
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />
        )}
        {children}
      </label>
    </Button>
  )
}
