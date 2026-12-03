import { useMemo, useState } from 'react'
import { FileLock, FileText } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { cn } from '@/lib/cn'
import { useTree } from './api'
import { docTitle } from './docLinkRules'
import { byRecent, foldersTo } from './tree'

/** 한 번에 보이는 문서 수. 더 찾으려면 제목을 친다. */
const LIMIT = 50

/**
 * 문서 바로가기(`/문서 바로가기`)나 채팅의 문서 카드(입력창의 문서 붙이기)로 넣을 문서를 고른다. 목록은 트리
 * 그대로(내가 볼 수 있는 문서)이고, `selfId`(지금 문서 자신)는 뺀다. 최근 고친 것부터, 폴더 경로를 흐리게 같이 보인다.
 * ponytail: 제목만 찾는다. 본문까지 찾으려면 `/search` 를 붙인다.
 */
export function DocLinkPicker({
  selfId,
  onPick,
  onClose,
}: {
  selfId?: string
  onPick: (docId: string) => void
  onClose: () => void
}) {
  const { data: tree } = useTree()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)

  const rows = useMemo(() => {
    if (!tree) return []
    const q = query.trim().toLowerCase()
    return tree.docs
      .filter((doc) => doc.id !== selfId && docTitle(doc).toLowerCase().includes(q))
      .sort(byRecent)
      .slice(0, LIMIT)
      .map((doc) => ({
        doc,
        path: foldersTo(doc.id, tree)
          .map((folder) => folder.title)
          .join(' / '),
      }))
  }, [tree, query, selfId])
  const active = Math.min(index, rows.length - 1)

  return (
    <Modal open onClose={onClose} title="문서 고르기" size="md">
      <input
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || rows.length === 0) return
          if (e.key === 'ArrowDown') setIndex((active + 1) % rows.length)
          else if (e.key === 'ArrowUp') setIndex((active + rows.length - 1) % rows.length)
          else if (e.key === 'Enter') onPick(rows[active].doc.id)
          else return
          e.preventDefault()
        }}
        placeholder="문서 제목으로 찾기"
        aria-label="문서 제목으로 찾기"
        className="border-line bg-surface text-fg placeholder:text-subtle focus:border-accent mb-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
      {rows.length === 0 ? (
        <p className="text-subtle py-6 text-center text-sm">
          {tree ? '맞는 문서가 없습니다' : '문서 목록을 불러오는 중입니다'}
        </p>
      ) : (
        <ul role="listbox" aria-label="문서" className="max-h-80 overflow-y-auto">
          {rows.map(({ doc, path }, i) => {
            const Icon = doc.locked ? FileLock : FileText
            return (
              <li key={doc.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => onPick(doc.id)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors',
                    i === active ? 'bg-surface-hover' : 'bg-transparent',
                  )}
                >
                  <Icon className="text-subtle size-4 shrink-0" />
                  <span className="text-fg truncate">{docTitle(doc)}</span>
                  {path && (
                    <span className="text-subtle ml-auto shrink truncate text-xs">{path}</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
