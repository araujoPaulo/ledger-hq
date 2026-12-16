import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import i18next from 'i18next'
import { describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { PasswordInput } from './PasswordInput'
import type { PasswordInputProps } from './PasswordInput'

await initI18n()
await i18next.changeLanguage('pt-PT')

function renderInput(props: Partial<PasswordInputProps> = {}) {
  const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault())
  render(
    <I18nextProvider i18n={i18next}>
      <form onSubmit={onSubmit}>
        <PasswordInput label="Segredo" {...props} />
      </form>
    </I18nextProvider>,
  )
  return { onSubmit, input: screen.getByLabelText('Segredo') }
}

describe('PasswordInput', () => {
  it('starts hidden', () => {
    const { input } = renderInput()

    expect(input).toHaveAttribute('type', 'password')
  })

  it('shows and hides what was typed, keeping the value and naming the next action', async () => {
    const { input } = renderInput()
    await userEvent.type(input, 'a secret')

    await userEvent.click(screen.getByRole('button', { name: 'Mostrar palavra-passe' }))
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveValue('a secret')

    await userEvent.click(screen.getByRole('button', { name: 'Ocultar palavra-passe' }))
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveValue('a secret')
  })

  it('does not submit the form it sits in', async () => {
    const { onSubmit } = renderInput()

    await userEvent.click(screen.getByRole('button', { name: 'Mostrar palavra-passe' }))

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('toggles from the keyboard, as the next stop after the field', async () => {
    const { input } = renderInput()

    await userEvent.click(input)
    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Mostrar palavra-passe' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')

    expect(input).toHaveAttribute('type', 'text')
  })

  // A shown password is a text field: browser spellcheck may send its
  // contents to a remote service, and phones would rewrite it.
  it('keeps spellcheck and text correction off', () => {
    const { input } = renderInput()

    expect(input).toHaveAttribute('spellcheck', 'false')
    expect(input).toHaveAttribute('autocapitalize', 'none')
    expect(input).toHaveAttribute('autocorrect', 'off')
  })

  it('disables the toggle with the field', () => {
    renderInput({ disabled: true })

    expect(screen.getByRole('button', { name: 'Mostrar palavra-passe' })).toBeDisabled()
  })

  it('keeps the field contract: ref, autocomplete, hint and error', () => {
    const ref = createRef<HTMLInputElement>()
    const { input } = renderInput({
      ref,
      autoComplete: 'current-password',
      hint: 'Doze caracteres',
      error: 'Demasiado curta.',
    })

    expect(ref.current).toBe(input)
    expect(input).toHaveAttribute('autocomplete', 'current-password')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Doze caracteres Demasiado curta.')
  })
})
