// Test helper: everything a template says to the user.
import JSZip from 'jszip'

/** Formal imperatives; the app addresses the user informally. */
export const FORMAL = /\b(preencha|apague|escolha|escreva|indique|use|deixe|confirme|corrija|guarde)\b/i

/** The XML of the whole file, so that notes and drop-down messages are included with the cells. */
export async function templateText(template: Blob): Promise<string> {
  const zip = await JSZip.loadAsync(await template.arrayBuffer())
  const parts = Object.values(zip.files).filter(({ name }) => name.endsWith('.xml'))
  return (await Promise.all(parts.map((part) => part.async('string')))).join('\n')
}
