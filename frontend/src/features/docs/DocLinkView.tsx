import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { FileLock, FileText, FileX } from 'lucide-react'
import { useNavigate, useParams } from 'react-router'
import { cn } from '@/lib/cn'
import { useTree } from './api'
import { docLinkAction, docTitle, HIDDEN_DOC, linkedDoc, safeDocId } from './DocLink'
import { setSplitDoc } from './splitDoc'

const CHIP =
  'mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 align-baseline text-[0.9em] leading-snug no-underline transition-colors'

/** 문서 바로가기 칩. 제목·잠금은 그릴 때 트리에서 찾는다(본문에는 `docId` 만 있다). */
export function DocLinkView({ node, selected }: NodeViewProps) {
  const { data: tree } = useTree()
  const { docId: mainDocId } = useParams()
  const navigate = useNavigate()
  const id = safeDocId(node.attrs.docId)
  const doc = id ? linkedDoc(tree, id) : null
  const tone = selected ? 'bg-accent-soft border-accent' : 'bg-sunken border-line'

  // 트리를 받는 중. 자리만 잡는다(제목을 모르니 글자를 넣지 않는다).
  if (doc === undefined) {
    return (
      <NodeViewWrapper as="span" data-doc-link={id} className={cn(CHIP, tone, 'text-subtle')}>
        <FileText className="size-3.5 shrink-0" />
        <span className="w-12" aria-label="문서 불러오는 중" />
      </NodeViewWrapper>
    )
  }

  if (!id || doc === null) {
    return (
      <NodeViewWrapper
        as="span"
        data-doc-link={id}
        title="권한이 없거나 지워진 문서입니다"
        className={cn(CHIP, tone, 'text-subtle opacity-70')}
      >
        <FileX className="size-3.5 shrink-0" />
        {HIDDEN_DOC}
      </NodeViewWrapper>
    )
  }

  const title = docTitle(doc)
  const Icon = doc.locked ? FileLock : FileText
  return (
    <NodeViewWrapper as="span" data-doc-link={id} className="inline">
      <a
        href={`/docs/${id}`}
        title={title}
        // 링크를 끌면 브라우저가 주소 글자를 본문에 떨어뜨린다(파일 칩과 같다).
        draggable={false}
        onClick={(e) => {
          const action = docLinkAction({
            docId: id,
            visible: true,
            mainDocId,
            wide: window.matchMedia('(min-width: 80rem)').matches,
            event: e,
          })
          if (action === 'browser') return
          e.preventDefault()
          if (action === 'split') setSplitDoc(id)
          else if (action === 'navigate') void navigate(`/docs/${id}`)
        }}
        className={cn(CHIP, tone, 'text-fg hover:bg-surface-hover cursor-pointer font-medium')}
      >
        <Icon className="text-subtle size-3.5 shrink-0" aria-hidden />
        <span className="sr-only">문서: </span>
        <span className="max-w-64 truncate">{title}</span>
      </a>
    </NodeViewWrapper>
  )
}
