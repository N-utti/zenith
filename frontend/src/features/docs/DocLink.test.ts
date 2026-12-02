import { strFromU8, unzipSync } from 'fflate'
import { Editor, generateHTML, generateJSON, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { describe, expect, it } from 'vitest'
import { Slice } from '@tiptap/pm/model'
import { docLinkAction, DocLink, DocLinkInput, pastedDocId, resolveDocLinks } from './DocLink'
import { buildDocx } from './docx'
import { FileChip } from './FileChip'
import { DOC_DRAG_TYPE, type DocTreeData } from './types'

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

  it('Ctrl/⌘·가운데 클릭은 브라우저에 맡기고, Shift/Alt 클릭은 가로챈다', () => {
    for (const key of ['ctrlKey', 'metaKey'] as const) {
      expect(docLinkAction({ ...base, event: { ...click, [key]: true } })).toBe('browser')
    }
    expect(docLinkAction({ ...base, event: { ...click, button: 1 } })).toBe('browser')
    // 데스크톱 셸에서 Shift 클릭은 주소창 없는 새 창이 뜬다.
    for (const key of ['shiftKey', 'altKey'] as const) {
      expect(docLinkAction({ ...base, event: { ...click, [key]: true } })).toBe('split')
    }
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

  it('링크 서식 안의 칩도 링크는 문서 주소 하나만 단다', () => {
    const linked: JSONContent = {
      type: 'docLink',
      attrs: { docId: ID },
      marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://a.com' } }],
    }
    expect(resolveDocLinks(linked, tree, 'https://zenith.example').marks).toEqual([
      { type: 'bold' },
      { type: 'link', attrs: { href: `https://zenith.example/docs/${ID}` } },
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

describe('DocLinkInput', () => {
  const SELF = 'self-doc'
  function editorFor(editable = true) {
    return new Editor({
      element: document.createElement('div'),
      editable,
      extensions: [...extensions, DocLinkInput.configure({ selfId: SELF })],
      content: '<p>본문</p>',
    })
  }
  const paste = (editor: Editor, text: string) =>
    editor.view.someProp('handlePaste', (handle) =>
      handle(
        editor.view,
        {
          clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') },
        } as unknown as ClipboardEvent,
        Slice.empty,
      ),
    ) ?? false
  const drop = (editor: Editor, id: string) =>
    editor.view.someProp('handleDrop', (handle) =>
      handle(
        editor.view,
        {
          dataTransfer: { getData: (type: string) => (type === DOC_DRAG_TYPE ? id : '') },
          clientX: 0,
          clientY: 0,
        } as unknown as DragEvent,
        Slice.empty,
        false,
      ),
    ) ?? false
  const chips = (editor: Editor) => JSON.stringify(editor.getJSON()).split('"docLink"').length - 1

  it('남의 문서 주소는 칩이 되고, 자기 주소는 그냥 붙는다', () => {
    const editor = editorFor()
    expect(paste(editor, `${location.origin}/docs/${SELF}`)).toBe(false)
    expect(chips(editor)).toBe(0)
    expect(paste(editor, `${location.origin}/docs/${ID}`)).toBe(true)
    expect(chips(editor)).toBe(1)
    editor.destroy()
  })

  it('자기 자신 칩은 붙여 넣은 내용에서 빠지고 다른 칩은 남는다', () => {
    const editor = editorFor()
    const slice = Slice.fromJSON(editor.schema, {
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'docLink', attrs: { docId: SELF } },
            { type: 'docLink', attrs: { docId: ID } },
          ],
        },
      ],
    })
    const out = editor.view.someProp('transformPasted', (f) => f(slice, editor.view, false))!
    expect(JSON.stringify(out.toJSON())).not.toContain(SELF)
    expect(JSON.stringify(out.toJSON())).toContain(ID)
    editor.destroy()
  })

  it('자기 자신을 놓으면 받기만 하고 넣지 않는다', () => {
    const editor = editorFor()
    expect(drop(editor, SELF)).toBe(true)
    expect(chips(editor)).toBe(0)
    editor.destroy()
  })

  it('읽기 전용에서는 놓기·붙이기를 받지 않는다', () => {
    const editor = editorFor(false)
    expect(drop(editor, ID)).toBe(false)
    expect(paste(editor, `${location.origin}/docs/${ID}`)).toBe(false)
    expect(chips(editor)).toBe(0)
    editor.destroy()
  })
})
