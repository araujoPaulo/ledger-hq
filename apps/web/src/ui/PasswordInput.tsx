import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, EyeOff } from 'lucide-react'
import { Button } from './Button'
import { Input } from './Input'
import type { InputProps } from './Input'

export type PasswordInputProps = Omit<InputProps, 'type' | 'inputMode' | 'leadingIcon' | 'trailing'>

/**
 * A password being typed, hidden until the person asks to see it. Every
 * password field uses this rather than `<Input type="password">`.
 *
 * Only for what is being typed: a stored password stays masked
 * (docs/design/guidelines.md §4).
 */
export function PasswordInput({ disabled, className, ...rest }: PasswordInputProps) {
  const { t } = useTranslation('common')
  const [visible, setVisible] = useState(false)
  const ToggleIcon = visible ? EyeOff : Eye

  return (
    <Input
      {...rest}
      disabled={disabled}
      type={visible ? 'text' : 'password'}
      // While shown this is a text field: without these, browser spellcheck
      // may send the password to a remote service, and phones rewrite it.
      spellCheck={false}
      autoCapitalize="none"
      autoCorrect="off"
      // Edge draws its own reveal button; one is enough.
      className={['[&::-ms-reveal]:hidden', className].filter(Boolean).join(' ')}
      trailing={
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={visible ? t('actions.hidePassword') : t('actions.showPassword')}
          onClick={() => setVisible((current) => !current)}
        >
          <ToggleIcon aria-hidden="true" className="h-4 w-4" />
        </Button>
      }
    />
  )
}
