import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FilePicker } from './FilePicker'

describe('FilePicker', () => {
  it('hands over the chosen file', async () => {
    const onPick = vi.fn()
    const onTooLarge = vi.fn()
    render(
      <FilePicker accept="application/pdf" maxBytes={1024} onPick={onPick} onTooLarge={onTooLarge}>
        Anexar
      </FilePicker>,
    )

    const file = new File(['%PDF-1.7'], 'doc.pdf', { type: 'application/pdf' })
    await userEvent.upload(screen.getByLabelText('Anexar'), file)

    expect(onPick).toHaveBeenCalledWith(file)
    expect(onTooLarge).not.toHaveBeenCalled()
  })

  it('hands over the same file when it is chosen twice', async () => {
    const onPick = vi.fn()
    render(
      <FilePicker accept="application/pdf" maxBytes={1024} onPick={onPick} onTooLarge={vi.fn()}>
        Anexar
      </FilePicker>,
    )

    const input = screen.getByLabelText('Anexar') as HTMLInputElement
    const file = new File(['%PDF-1.7'], 'doc.pdf', { type: 'application/pdf' })

    await userEvent.upload(input, file)
    expect(input.value).toBe('')
    await userEvent.upload(input, file)
    expect(input.value).toBe('')

    expect(onPick).toHaveBeenCalledTimes(2)
  })

  it('refuses a file over the limit', async () => {
    const onPick = vi.fn()
    const onTooLarge = vi.fn()
    render(
      <FilePicker accept="application/pdf" maxBytes={3} onPick={onPick} onTooLarge={onTooLarge}>
        Anexar
      </FilePicker>,
    )

    const file = new File(['1234'], 'big.pdf', { type: 'application/pdf' })
    await userEvent.upload(screen.getByLabelText('Anexar'), file)

    expect(onTooLarge).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('uses inputLabel as the accessible name', () => {
    render(
      <FilePicker
        accept="application/pdf"
        maxBytes={1024}
        inputLabel="Anexar situação atual"
        onPick={vi.fn()}
        onTooLarge={vi.fn()}
      >
        Anexar
      </FilePicker>,
    )

    expect(screen.getByLabelText('Anexar situação atual')).toBeInTheDocument()
  })

  it('disables the input while loading', () => {
    render(
      <FilePicker accept="application/pdf" maxBytes={1024} isLoading onPick={vi.fn()} onTooLarge={vi.fn()}>
        Anexar
      </FilePicker>,
    )

    expect(screen.getByLabelText('Anexar')).toBeDisabled()
  })
})
