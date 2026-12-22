// Where the focus and the screen go when an import ends.
import { render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../i18n'
import { ImportResult, type ImportOutcome } from './ImportResult'

await initI18n()
await i18next.changeLanguage('pt-PT')

const OUTCOMES: ImportOutcome[] = [
  { rowNumber: 2, title: 'Ana Inventada', status: 'created' },
  { rowNumber: 3, title: 'Zé Errado', status: 'invalid', issues: [{ header: 'NIF', code: 'invalid' }] },
]
const NOTICE = 'Apaga o ficheiro.'

const page = (outcomes: ImportOutcome[] | null, notice?: string) => (
  <I18nextProvider i18n={i18next}>
    <button type="button">before</button>
    <input type="file" aria-label="file" />
    <input type="password" aria-label="password" />
    <textarea aria-label="notes" />
    <select aria-label="kind" />
    <ImportResult outcomes={outcomes} itemLabel="clients" notice={notice} />
  </I18nextProvider>
)

const scrollIntoView = vi.fn()

beforeEach(() => {
  scrollIntoView.mockClear()
  Element.prototype.scrollIntoView = scrollIntoView // jsdom has none
})

describe('ImportResult', () => {
  it('moves the focus and the screen to the top of the result, which is named by its summary', () => {
    const { rerender } = render(page(null))
    rerender(page(OUTCOMES))

    const result = screen.getByRole('group', { name: '1 cliente criado · 1 linha com erros' })
    expect(result).toHaveFocus()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.instances[0]).toBe(result)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  })

  it('includes the notice in what is focused, shown first, and announces both only once', () => {
    const { rerender } = render(page(null, NOTICE))
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
    rerender(page(OUTCOMES, NOTICE))

    const result = screen.getByRole('group', { name: `1 cliente criado · 1 linha com erros ${NOTICE}` })
    expect(result).toHaveFocus()
    expect(result.textContent?.startsWith(NOTICE)).toBe(true)
    // The focused element's name is read out; a live region would repeat it.
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('leaves the focus alone on the first render, when a new file clears the result, and on later renders', () => {
    const { rerender } = render(page(null, NOTICE))
    const before = screen.getByRole('button', { name: 'before' })
    expect(document.body).toHaveFocus()

    rerender(page(OUTCOMES, NOTICE))
    before.focus()
    rerender(page(OUTCOMES, NOTICE))
    expect(before).toHaveFocus()
    rerender(page(null, NOTICE))
    expect(before).toHaveFocus()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it.each(['password', 'notes', 'kind'])('leaves the user in the %s field, and announces the result instead', (field) => {
    const { rerender } = render(page(null, NOTICE))
    const region = screen.getByRole('status')
    screen.getByLabelText(field).focus()
    rerender(page(OUTCOMES, NOTICE))

    expect(screen.getByLabelText(field)).toHaveFocus()
    expect(scrollIntoView).not.toHaveBeenCalled()
    // The same region, there from the start, or its text would not be announced.
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent(`1 cliente criado · 1 linha com erros. ${NOTICE}`)

    rerender(page(null, NOTICE))
    expect(region).toBeEmptyDOMElement()
  })

  it.each(['file', 'before'])('takes the focus from the %s control, where nothing is typed', (control) => {
    const { rerender } = render(page(null))
    ;(screen.queryByLabelText(control) ?? screen.getByRole('button', { name: control })).focus()
    rerender(page(OUTCOMES))

    expect(screen.getByRole('group')).toHaveFocus()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('moves there again for the result of the next file', () => {
    const { rerender } = render(page(OUTCOMES))
    screen.getByRole('button', { name: 'before' }).focus()
    rerender(page(null))
    rerender(page([OUTCOMES[0]!]))
    expect(screen.getByRole('group', { name: '1 cliente criado' })).toHaveFocus()
  })
})
