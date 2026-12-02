import { Extension, Node, type JSONContent } from '@tiptap/core'
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { docIdOf, internalPath } from '@/lib/links'
import { serverOrigin } from '@/lib/serverOrigin'
import { UNTITLED_DOC } from './api'
import { DocLinkView } from './DocLinkView'
import { insertChip } from './FileChip'
import { DOC_DRAG_TYPE, type DocSummary, type DocTreeData } from './types'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    docLink: {
      setDocLink: (docId: string) => ReturnType
    }
  }
}

/** 슬래시 메뉴가 "문서 고르기 창을 열어 달라"고 알리는 신호. 파일 칩(`PICK_FILE_EVENT`)과 같은 방식이다. */
export const PICK_DOC_LINK_EVENT = 'zenith:pick-doc-link'

/** 트리에 없는 문서(권한 없음·휴지통·삭제)를 가리키는 칩의 이름. */
export const HIDDEN_DOC = '볼 수 없는 문서'

/** 문서 id 로 쓸 수 있는 글자면 그대로, 아니면 `null`. 속성은 붙여넣은 HTML 이나 남의 편집(Y.Doc)에서도 온다. */
export function safeDocId(value: unknown): string | null {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : null
}

/** 문서 화면 주소. 「링크 복사」 와 같은 꼴(서버 주소 기준)이라 채팅에 붙이면 문서 카드가 된다. */
export const docUrl = (docId: string) => `${serverOrigin() || location.origin}/docs/${docId}`

/**
 * 붙여 넣은 글이 통째로 제니스 문서 주소 하나면 그 문서 id. 문장 속 주소·다른 오리진·다른 화면 주소는 `null`
 * (그냥 글·링크로 붙는다). 채팅 입력창의 문서 카드(`Composer`)와 같은 판정이다.
 */
export function pastedDocId(text: string, origins: readonly string[]): string | null {
  const pasted = text.trim()
  if (!pasted || /\s/.test(pasted)) return null
  const path = pasted.startsWith('/') ? pasted : internalPath(pasted, origins)
  return safeDocId(docIdOf(path ?? ''))
}

/** 칩이 가리키는 문서. 트리를 아직 못 받았으면 `undefined`, 트리에 없으면(볼 수 없음) `null`. */
export function linkedDoc(
  tree: DocTreeData | undefined,
  docId: unknown,
): DocSummary | null | undefined {
  if (!tree) return undefined
  return tree.docs.find((doc) => doc.id === docId) ?? null
}

export const docTitle = (doc: DocSummary) => doc.title || UNTITLED_DOC

/**
 * 칩을 눌렀을 때 할 일.
 * - `browser`: Ctrl/⌘·가운데 클릭. 가로채지 않아 브라우저가 새 탭으로 연다.
 * - `none`: 볼 수 없는 문서, 또는 본 화면에 열린 문서 자신(같은 문서 두 벌 방지, AppLayout 과 같은 규칙).
 * - `split`: 넓은 화면. 오른쪽 칸에 연다(이미 열린 오른쪽 칸 안의 칩이면 그 칸을 바꾼다).
 * - `navigate`: 오른쪽 칸이 뜨지 않는 좁은 화면. 그 문서로 옮긴다.
 */
export function docLinkAction(input: {
  docId: string
  visible: boolean
  /** 본 화면(주소)에 열린 문서. */
  mainDocId: string | undefined
  /** 오른쪽 칸이 뜨는 폭인지(AppLayout 의 `xl`). */
  wide: boolean
  event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey'>
}): 'browser' | 'none' | 'split' | 'navigate' {
  const { event } = input
  // Shift·Alt 클릭은 가로챈다. 데스크톱 셸에서 Shift 클릭이 주소창 없는 새 창을 띄운다.
  if (event.button !== 0 || event.ctrlKey || event.metaKey) return 'browser'
  if (!input.visible || input.docId === input.mainDocId) return 'none'
  return input.wide ? 'split' : 'navigate'
}

/**
 * 내보내기용. 본문의 문서 칩을 제목 글자(문서 주소 링크)로 바꾼다. 볼 수 없는 문서는 「(볼 수 없는 문서)」.
 * 변환기(docx·hwpx)는 글자와 링크만 알면 된다.
 */
export function resolveDocLinks(
  node: JSONContent,
  tree: DocTreeData | undefined,
  origin: string,
): JSONContent {
  if (node.type === 'docLink') {
    const id = safeDocId(node.attrs?.docId)
    const doc = id ? linkedDoc(tree, id) : null
    if (!id || !doc) return { type: 'text', text: `(${HIDDEN_DOC})` }
    const link = { type: 'link', attrs: { href: `${origin}/docs/${id}` } }
    return {
      type: 'text',
      text: docTitle(doc),
      // 링크 서식 안의 칩이면 그 링크는 버린다. 변환기는 첫 링크만 쓴다.
      marks: [...(node.marks ?? []).filter((mark) => mark.type !== 'link'), link],
    }
  }
  if (!node.content) return node
  return {
    ...node,
    content: node.content.map((child) => resolveDocLinks(child, tree, origin)),
  }
}

/**
 * 다른 워크스페이스 문서로 가는 바로가기 칩. 글줄 안 원자 노드라 파일 칩처럼 문단·목록·표 칸 어디에나 놓인다.
 * **`docId` 만 저장한다.** 제목은 그릴 때 트리(내가 볼 수 있는 문서)에서 찾는다. 열람 제한 폴더의 문서 제목이
 * 본문을 타고 못 보는 사람에게 새지 않고, 대상 문서 이름이 바뀌면 칩도 따라 바뀐다.
 * 복사한 HTML·글자에는 제목 대신 문서 주소가 실린다(바깥 앱에 붙여도, 채팅에 붙이면 문서 카드가 된다).
 */
export const DocLink = Node.create({
  name: 'docLink',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return {
      docId: {
        default: null,
        parseHTML: (el) => safeDocId(el.getAttribute('data-doc-link')),
        renderHTML: () => ({}),
      },
    }
  },

  parseHTML() {
    // 링크 서식(`a[href]`)보다 먼저 본다. 아니면 칩이 그냥 주소 링크로 붙는다.
    return [
      {
        tag: 'a[data-doc-link]',
        priority: 100,
        getAttrs: (el) => (safeDocId(el.getAttribute('data-doc-link')) ? null : false),
      },
    ]
  },

  renderHTML({ node }) {
    const id = safeDocId(node.attrs.docId)
    if (!id) return ['span', {}, `(${HIDDEN_DOC})`]
    return ['a', { 'data-doc-link': id, href: docUrl(id) }, docUrl(id)]
  },

  renderText({ node }) {
    const id = safeDocId(node.attrs.docId)
    return id ? docUrl(id) : `(${HIDDEN_DOC})`
  },

  addNodeView() {
    return ReactNodeViewRenderer(DocLinkView)
  },

  addCommands() {
    return {
      setDocLink:
        (docId) =>
        ({ commands, state }) =>
          insertChip(commands, state, { type: this.name, attrs: { docId } }),
    }
  },
})

/**
 * 문서 바로가기를 넣는 두 길. 편집기에만 붙는다(버전 미리보기에는 없다). `selfId` 는 지금 문서다.
 * - 사이드바 트리의 문서 줄을 본문에 끌어 놓으면 그 자리에 칩. 화면 오른쪽의 「오른쪽에 열기」 칸(AppLayout)은
 *   본문 위에 떠서 그쪽에 놓은 것은 여기까지 오지 않는다. 그 칸이 오른쪽 문서를 통째로 덮으므로 오른쪽 칸의
 *   편집기에는 끌어 넣을 수 없다(슬래시 메뉴·붙여넣기로는 된다). 읽기 전용이면 넣지 않는다.
 * - 문서 주소 하나만 붙여 넣으면 칩. 문장 속 주소는 그냥 링크로 붙는다.
 * 자기 자신은 넣지 않는다. 다른 문서에서 복사해 온 자기 자신 칩도 붙여넣을 때 걸러 낸다.
 */
export const DocLinkInput = Extension.create<{ selfId: string }>({
  name: 'docLinkInput',
  addOptions: () => ({ selfId: '' }),
  addProseMirrorPlugins() {
    const { editor } = this
    const { selfId } = this.options
    const withoutSelf = (content: Fragment): Fragment => {
      const kept: PmNode[] = []
      content.forEach((node) => {
        if (node.type.name === 'docLink' && node.attrs.docId === selfId) return
        kept.push(node.isLeaf ? node : node.copy(withoutSelf(node.content)))
      })
      return Fragment.fromArray(kept)
    }
    return [
      new Plugin({
        props: {
          handleDrop: (view, event) => {
            const id = safeDocId(event.dataTransfer?.getData(DOC_DRAG_TYPE))
            if (!id || !view.editable) return false
            if (id !== selfId) {
              const at = view.posAtCoords({
                left: event.clientX,
                top: event.clientY,
              })?.pos
              if (at !== undefined) editor.chain().focus().setTextSelection(at).setDocLink(id).run()
            }
            // 트리 줄은 링크라 브라우저가 주소 글자도 싣는다. 자기 자신을 놓아도 그 글자가 떨어지지 않게 받는다.
            return true
          },
          handlePaste: (view, event) => {
            if (!view.editable) return false
            const text = event.clipboardData?.getData('text/plain') ?? ''
            const id = pastedDocId(text, [location.origin, serverOrigin()])
            if (!id || id === selfId) return false
            editor.chain().deleteSelection().setDocLink(id).run()
            return true
          },
          transformPasted: (slice) =>
            new Slice(withoutSelf(slice.content), slice.openStart, slice.openEnd),
        },
      }),
    ]
  },
})
