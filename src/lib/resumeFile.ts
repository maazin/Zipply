// Extract text (and, for PDFs, positioned text items) from a resume file in the
// browser. pdf.js replaces pdftotext; mammoth reads Word files.
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import mammoth from 'mammoth'
import type { Links, PageLayout, ResumeContent, TextItem } from '@/shared/types'
import { toB64 } from './crypto'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export const ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** Rebuild reading-order text from positioned items: new line when the baseline moves. */
export function itemsToText(pages: PageLayout[]): string {
  return pages
    .map((p) => {
      let out = ''
      let lastY: number | null = null
      let right = 0
      for (const it of p.items) {
        if (!it.str.trim()) continue
        if (lastY != null && Math.abs(it.y - lastY) > Math.max(2, it.h * 0.5)) out += '\n'
        // Preserve large column gaps between employer and city, or role and dates.
        else if (out && it.x - right > p.width * 0.12) out += ' | '
        else if (out && !out.endsWith(' ') && !it.str.startsWith(' ')) out += ' '
        out += it.str
        lastY = it.y
        right = it.x + it.w
      }
      return out
    })
    .join('\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/ {2,}/g, ' ')
}

// Only resolve a visible profile label in the first page header. Never use a
// project link, follow the URL, or copy tracking parameters into the profile.
export function headerProfiles(page: PageLayout, annotations: { url?: string; rect?: number[] }[]): Partial<Links> {
  const result: Partial<Links> = {}
  for (const { url, rect } of annotations) {
    if (!url || !rect || rect.length !== 4 || rect[1] < page.height * 0.8) continue
    const match = url.match(/^https?:\/\/(?:www\.)?(linkedin\.com\/in\/[\w%-]+|github\.com\/[\w-]+)\/?(?:[?#].*)?$/i)
    if (!match) continue
    const key = /^github/i.test(match[1]) ? 'github' : 'linkedin'
    const labeled = page.items.some(it => {
      if (it.y < rect[1] - 2 || it.y > rect[3] + 2 || it.x > rect[2] || it.x + it.w < rect[0]) return false
      // Some PDF writers encode the entire contact row as one text item.
      return it.str.split(/[|•·]/).some(part => part.trim().toLowerCase() === key)
    })
    if (labeled && !result[key]) result[key] = 'https://' + match[1]
  }
  return result
}

async function extractPdf(data: ArrayBuffer, links: Partial<Links>): Promise<ResumeContent> {
  // pdf.js transfers (detaches) the buffer it's given to its worker, so give it a copy.
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)), isEvalSupported: false, useSystemFonts: true }).promise
  const pages: PageLayout[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const vp = page.getViewport({ scale: 1 })
    const tc = await page.getTextContent()
    const items: TextItem[] = []
    for (const raw of tc.items) {
      if (!('str' in raw) || !raw.str) continue
      items.push({ str: raw.str, x: raw.transform[4], y: raw.transform[5], w: raw.width, h: raw.height || Math.abs(raw.transform[3]) })
    }
    pages.push({ width: vp.width, height: vp.height, items })
    if (i === 1) Object.assign(links, headerProfiles(pages[0], await page.getAnnotations().catch(() => [])))
  }
  await doc.destroy()
  return { text: itemsToText(pages), pages }
}

async function extractDocx(data: ArrayBuffer): Promise<ResumeContent> {
  const { value } = await mammoth.extractRawText({ arrayBuffer: data })
  return { text: value.replace(/\n{3,}/g, '\n\n').trim() }
}

export async function readResumeFile(file: File): Promise<{ content: ResumeContent; data: string; mime: string; links: Partial<Links> }> {
  const buf = await file.arrayBuffer()
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  const isDocx = /wordprocessingml/.test(file.type) || /\.docx$/i.test(file.name)
  if (!isPdf && !isDocx) throw new Error('Use a PDF or Word (.docx) file.')
  if (file.size > 8 * 1024 * 1024) throw new Error('That file is over 8 MB.')
  // Encode the file before parsing, so nothing the parsers do to the buffer matters.
  const data = toB64(buf)
  const links: Partial<Links> = {}
  const content = isPdf ? await extractPdf(buf, links) : await extractDocx(buf)
  return {
    content,
    links,
    data,
    mime: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }
}
