import { strFromU8, unzipSync } from 'fflate'
import { Editor, generateHTML, generateJSON, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { describe, expect, it } from 'vitest'
import { docLinkAction, DocLink, pastedDocId, resolveDocLinks } from './DocLink'
import { buildDocx } from './docx'
import { FileChip } from './FileChip'
import type { DocTreeData } from './types'

const extensions = [StarterKit, FileChip, DocLink]
const ID = '3f2b8c1e-0000-4000-8000-000000000001'
const ORIGINS = ['http://localhost:3000', 'https://zenith.example']

describe('직렬화', () => {
  it('HTML 을 오가도 docId 만 남고 제목은 저장되지 않는다', () => {
    const json = generateJSON(
      `<p>참고 <a data-doc-link="${ID}" href="https://x/docs/${ID}">Meridian 기업 분석</a></p>`,
      extensions,
    )
    const chip = json.content[0].content[1]
    expect(chip).toEqual({ type: 'docLink', attrs: { docId: ID } })
    expect(JSON.stringify(json)).not.toContain('Meridian')

    // 다시 HTML 로. 제목 대신 문서 주소가 실리고, 그걸 다시 읽어도 같은 칩이다.
    const html = generateHTML(json, extensions)
    expect(html).toContain(`data-doc-link="${ID}"`)
    expect(html).not.toContain('Meridian')
    expect(generateJSON(html, extensions)).toEqual(json)
  })

  it('id 가 아닌 값은 칩이 되지 않고, Y.Doc 에서 온 이상한 값도 그리다 죽지 않는다', () => {
    const json = generateJSON(
      '<p><a data-doc-link="x/../y" href="https://a.com">글</a></p>',
      extensions,
    )
    expect(JSON.stringify(json)).not.toContain('docLink')

    const bad = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'docLink', attrs: { docId: 0 } }],
        },
      ],
    }
    expect(generateHTML(bad, extensions)).toContain('(볼 수 없는 문서)')
  })

  it('setDocLink 는 커서 자리에 칩을 넣는다', () => {
    const editor = new Editor({
      element: null,
      extensions,
      content: '<p>보고서</p>',
    })
    editor.chain().setTextSelection(4).setDocLink(ID).run()
    const inside = editor.getJSON().content?.[0].content ?? []
    expect(inside.map((node) => node.type)).toEqual(['text', 'docLink'])
    editor.destroy()
  })
})

describe('붙여넣은 주소', () => {
  it('글 전체가 문서 주소 하나일 때만 id 를 준다', () => {
    expect(pastedDocId(`https://zenith.example/docs/${ID}`, ORIGINS)).toBe(ID)
    expect(pastedDocId(`  http://localhost:3000/docs/${ID}\n`, ORIGINS)).toBe(ID)
    expect(pastedDocId(`/docs/${ID}`, ORIGINS)).toBe(ID)
  })

  it('문장 속 주소·다른 오리진·다른 화면은 그대로 둔다', () => {
    expect(pastedDocId(`이거 봐 https://zenith.example/docs/${ID}`, ORIGINS)).toBeNull()
    expect(pastedDocId(`https://evil.example/docs/${ID}`, ORIGINS)).toBeNull()
    expect(pastedDocId('https://zenith.example/docs', ORIGINS)).toBeNull()
    expect(pastedDocId('https://zenith.example/docs/trash', ORIGINS)).toBeNull()
    expect(pastedDocId(`https://zenith.example/docs/${ID}/x`, ORIGINS)).toBeNull()
    expect(pastedDocId('https://zenith.example/chat/abc', ORIGINS)).toBeNull()
    expect(pastedDocId('', ORIGINS)).toBeNull()
  })
})

describe('누를 때', () => {
  const click = {
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  }
  const base = {
    docId: ID,
    visible: true,
    mainDocId: 'main',
    wide: true,
    event: click,
  }

  it('넓은 화면은 오른쪽에, 좁은 화면은 그 문서로 옮긴다', () => {
    expect(docLinkAction(base)).toBe('split')
    expect(docLinkAction({ ...base, wide: false })).toBe('navigate')
  })

  it('오른쪽 칸 안의 칩도 오른쪽 칸을 그 문서로 바꾼다', () => {
    // 오른쪽 칸에서도 본 화면 문서는 주소의 문서다. 오른쪽 문서 id 와는 상관없다.
    expect(docLinkAction({ ...base, mainDocId: 'left-doc' })).toBe('split')
  })

  it('본 화면 문서 자신과 볼 수 없는 문서는 아무것도 하지 않는다', () => {
    expect(docLinkAction({ ...base, mainDocId: ID })).toBe('none')
    expect(docLinkAction({ ...base, visible: false })).toBe('none')
  })

  it('수식 키·가운데 클릭은 브라우저에 맡긴다', () => {
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'] as const) {
      expect(docLinkAction({ ...base, event: { ...click, [key]: true } })).toBe('browser')
    }
    expect(docLinkAction({ ...base, event: { ...click, button: 1 } })).toBe('browser')
  })
})

describe('내보내기', () => {
  const tree = {
    folders: [],
    docs: [{ id: ID, title: 'Meridian 기업 분석' }],
  } as unknown as DocTreeData
  const body: JSONContent = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '참고 ' },
          { type: 'docLink', attrs: { docId: ID } },
          { type: 'docLink', attrs: { docId: 'gone' } },
        ],
      },
    ],
  }

  it('칩은 제목 글자와 문서 주소 링크로, 볼 수 없는 문서는 안내 글로 나간다', () => {
    const out = resolveDocLinks(body, tree, 'https://zenith.example')
    expect(out.content?.[0].content).toEqual([
      { type: 'text', text: '참고 ' },
      {
        type: 'text',
        text: 'Meridian 기업 분석',
        marks: [
          {
            type: 'link',
            attrs: { href: `https://zenith.example/docs/${ID}` },
          },
        ],
      },
      { type: 'text', text: '(볼 수 없는 문서)' },
    ])
  })

  it('docx 에 제목과 문서 주소 링크가 실린다', () => {
    const doc = resolveDocLinks(body, tree, 'https://zenith.example')
    const zip = unzipSync(
      buildDocx({
        title: 't',
        doc,
        images: new Map(),
        origin: 'https://zenith.example',
      }),
    )
    expect(strFromU8(zip['word/document.xml'])).toContain('Meridian 기업 분석')
    expect(strFromU8(zip['word/document.xml'])).toContain('(볼 수 없는 문서)')
    expect(strFromU8(zip['word/_rels/document.xml.rels'])).toContain(`/docs/${ID}`)
  })
})
