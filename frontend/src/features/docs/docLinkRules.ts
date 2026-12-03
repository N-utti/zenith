import type { MouseEvent } from 'react'
import { useNavigate, useParams } from 'react-router'
import { serverOrigin } from '@/lib/serverOrigin'
import { UNTITLED_DOC } from './api'
import { setSplitDoc } from './splitDoc'
import type { DocSummary } from './types'

// 문서 바로가기의 판정만 따로 둔다. `DocLink.ts` 는 편집기(tiptap)를 끌고 와서, 처음부터 실리는 채팅 화면이
// 거기서 가져다 쓰면 편집기 묶음까지 같이 실린다.

/** 문서 id 로 쓸 수 있는 글자면 그대로, 아니면 `null`. 속성은 붙여넣은 HTML 이나 남의 편집(Y.Doc)에서도 온다. */
export function safeDocId(value: unknown): string | null {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : null
}

/** 문서 화면 주소. 「링크 복사」 와 같은 꼴(서버 주소 기준)이라 채팅에 붙이면 문서 카드가 된다. */
export const docUrl = (docId: string) => `${serverOrigin() || location.origin}/docs/${docId}`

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
 * 채팅의 문서 링크(메시지의 문서 카드·글 속 문서 칩)를 `docLinkAction` 대로 연다. 넓은 화면은 채팅을 둔 채
 * 오른쪽에 띄운다. 링크(`href`)는 그대로라 Ctrl/⌘ 클릭은 새 탭이다.
 * `stay` 면 좁은 화면에서도 옮기지 않는다(입력창의 보내기 전 카드. 쓰던 글을 두고 화면이 바뀌면 안 된다).
 */
export function useDocLinkClick() {
  const { docId: mainDocId } = useParams()
  const navigate = useNavigate()
  return (e: MouseEvent, docId: string, { to = `/docs/${docId}`, stay = false } = {}) => {
    const action = docLinkAction({
      docId,
      visible: true,
      mainDocId,
      wide: window.matchMedia('(min-width: 80rem)').matches,
      event: e,
    })
    if (action === 'browser') return
    e.preventDefault()
    if (action === 'split') setSplitDoc(docId)
    else if (action === 'navigate' && !stay) void navigate(to)
  }
}
