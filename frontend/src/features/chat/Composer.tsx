import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react'
import { FileText, Paperclip, Send, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import { markOnboarding } from '@/features/home/onboarding'
import { MentionTextarea } from '@/features/people/MentionTextarea'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'
import { useDoc } from '@/features/docs/api'
import { DocLinkPicker } from '@/features/docs/DocLinkPicker'
import { docUrl, safeDocId } from '@/features/docs/docLinkRules'
import { DOC_DRAG_TYPE } from '@/features/docs/types'
import { docIdOf, internalPath } from '@/lib/links'
import { serverOrigin } from '@/lib/serverOrigin'
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_BODY_CHARS, uploadAttachment } from './api'
import { isImage, reorder } from './attachments'
import { isAiCommand } from './aiCommand'
import { useChatSocketContext } from './ChatSocketContext'
import { getDraft, setDraft } from './drafts'
import { DocCard } from './MessageList'
import type { ChatAttachment, Person } from './types'

/** 끊겨서 못 보냈다는 문구. 다시 연결되면 이 문구만 지운다. */
const DISCONNECTED = '연결이 끊겨 보내지 못했습니다. 연결되면 다시 시도하세요.'
/** 카드만 달고 보내려 할 때. 서버는 글이나 첨부가 있어야 받는다. 글을 치면 지운다. */
const DOC_ONLY = '문서 카드만으로는 보낼 수 없습니다. 한 줄 글을 같이 써 주세요.'

export function Composer({
  channelId,
  channelName,
  hash,
  mentionCandidates,
  onTyping,
}: {
  channelId: string
  channelName: string
  /** 공개 채널은 이름 앞에 `#` 을 붙인다(채널 목록·헤더와 같은 표기). DM·비공개 채널은 안 붙인다. */
  hash: boolean
  /** @ 자동완성 후보(DM 은 상대만, 채널은 멤버 전원). */
  mentionCandidates: Person[]
  onTyping: () => void
}) {
  const { connected, sendMessage } = useChatSocketContext()
  // 다른 방에 다녀와도 쓰던 글이 남는다(`drafts`). 첨부는 남기지 않는다.
  const [body, setBody] = useState(() => getDraft(channelId))
  /** 올려 둔 파일. 보내기 전까지는 서버에만 있고 어느 메시지에도 안 붙어 있다. */
  const [files, setFiles] = useState<ChatAttachment[]>([])
  /** 올라가는 중인 개수. 개수 상한은 이것까지 세야 한다. */
  const [uploading, setUploading] = useState(0)
  /**
   * 사진 미리보기. 첨부 주소(`url`)마다 고른 파일 자체를 data 주소로 읽어 둔다. 서버 주소로는 못
   * 그린다. 서버는 메시지에 실린 파일만 내주고 아직 안 보낸 파일은 404 다(백엔드 #324). blob 주소도
   * 못 쓴다. 운영 서버의 보안 정책이 그림 출처를 자기 자신과 data 로만 연다(`infra/caddy/Caddyfile`).
   * ponytail: 원본을 통째로 읽어 10MB 사진 열 장이면 백수십 MB 를 문자열로 든다. 무거워지면
   * canvas 로 줄여서 든다.
   */
  const [previews, setPreviews] = useState<Record<string, string>>({})
  /**
   * 문서 카드(`doc_ref`). 문서 주소를 붙여 넣거나, 문서 붙이기 버튼으로 고르거나, 사이드바 문서 줄을 끌어 놓아
   * 단다. 메시지 하나에 하나라 새로 달면 바꾼다. 주소(`url`)는 붙여 넣은 글 그대로다. 떼면 글로 되돌린다.
   * 고르거나 끌어 단 카드는 붙여 넣은 글이 없어 `null` 이다.
   */
  const [doc, setDoc] = useState<{ id: string; url: string | null } | null>(null)
  /** 문서 고르는 창이 떠 있는지. */
  const [pickingDoc, setPickingDoc] = useState(false)
  /** 사이드바 문서 줄을 입력창 위로 끌고 있는지. */
  const [docOver, setDocOver] = useState(false)
  /** 화면 어디서든 사이드바 문서 줄을 끌고 있는지. 그동안 입력창을 「오른쪽에 열기」 칸 위로 올린다. */
  const [docDrag, setDocDrag] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  // 카드를 조회하는 동안은 보내지 않는다. 서버가 카드를 거절하면 메시지째 버려지는데 입력창은 이미 비운 뒤다.
  const docQuery = useDoc(doc?.id ?? '', doc !== null)
  const docGone = doc !== null && (docQuery.isError || Boolean(docQuery.data?.deleted_at))
  const [error, setError] = useState<string | null>(null)
  /**
   * 끊겨서 못 보낸 적이 있는지. 문구를 상태에 담지 않고 이 깃발과 `connected` 로 만든다.
   * 담아 두면 다시 연결된 뒤에도 지울 곳이 없어 빨간 문구가 남는다.
   */
  const [triedOffline, setTriedOffline] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  /** 입력칸 위에 덮어 그리는 `/ai` 칩 층. 입력칸이 스크롤되면 같이 올린다. */
  const chipLayer = useRef<HTMLDivElement>(null)

  const pick = async (list: FileList | null) => {
    setError(null)
    const chosen = [...(list ?? [])]
    if (chosen.length === 0) return
    // 올라가는 중인 것도 센다. 안 그러면 두 번에 나눠 고를 때 상한을 넘긴다.
    if (files.length + uploading + chosen.length > MAX_ATTACHMENTS) {
      return setError(`파일은 ${MAX_ATTACHMENTS}개까지 붙일 수 있습니다.`)
    }
    // 상한은 서버가 강제하지만 여기서 먼저 걸러야 10MB 를 올렸다가 422 를 보지 않는다.
    const tooBig = chosen.find((file) => file.size > MAX_ATTACHMENT_BYTES)
    if (tooBig) return setError(`${tooBig.name} 은 10MB 를 넘습니다.`)
    const empty = chosen.find((file) => file.size === 0)
    if (empty) return setError(`${empty.name} 은 빈 파일입니다.`)

    setUploading((n) => n + chosen.length)
    for (const file of chosen) {
      try {
        const attachment = await uploadAttachment(channelId, file)
        setFiles((prev) => [...prev, attachment])
        if (isImage(file.name)) {
          const reader = new FileReader()
          reader.onload = () =>
            setPreviews((prev) => ({ ...prev, [attachment.url]: reader.result as string }))
          reader.readAsDataURL(file)
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : `${file.name} 을 업로드하지 못했습니다.`)
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  // 파일을 창 어디에 놓아도 이 대화에 붙인다. 입력창에만 받으면 메시지 목록에 놓은 파일은
  // 브라우저가 그 파일로 화면을 바꿔 버린다. 글이나 문서 줄을 끄는 것은 건드리지 않는다.
  const [dragging, setDragging] = useState(false)
  // 화면 안에서 시작한 끌기. 크롬은 대화 속 그림을 끌 때도 파일이라고 알려서, 가리지 않으면
  // 그림을 살짝 끌었다 놓는 것만으로 같은 그림이 다시 올라간다. dragstart 는 화면 안의 끌기에만 온다.
  const fromPage = useRef(false)
  const onFileDrag = useEffectEvent((e: DragEvent) => {
    if (fromPage.current || !e.dataTransfer?.types.includes('Files')) return
    // 사이드바 문서 트리의 폴더가 먼저 받았다(파일 가져오기). 대화에 같이 붙이지 않는다.
    if (e.defaultPrevented) return setDragging(false)
    // 화면을 나눠 오른쪽에 띄운 문서에 놓는 파일은 그 문서 것이다(편집기가 받는다). 대화에 같이 붙이지 않는다.
    if (e.target instanceof Element && e.target.closest('[data-split-doc]'))
      return setDragging(false)
    e.preventDefault()
    if (e.type === 'dragover') return setDragging(true)
    setDragging(false)
    if (e.type === 'drop') void pick(e.dataTransfer.files)
  })
  useEffect(() => {
    const handle = (e: DragEvent) => onFileDrag(e)
    // 창 밖으로 나가면(`relatedTarget` 이 없다) 안내를 거둔다. 요소 사이를 옮길 때도 dragleave 는 온다.
    const leave = (e: DragEvent) => e.relatedTarget === null && setDragging(false)
    const start = (e: DragEvent) => {
      // 끌기를 시작하자마자 취소했으면(트리가 옮기는 중) dragend 가 안 온다. 세우면 파일 놓기가 계속 막힌다.
      if (e.defaultPrevented) return
      fromPage.current = true
      if (e.dataTransfer?.types.includes(DOC_DRAG_TYPE)) setDocDrag(true)
    }
    // Esc 로 그만둬도 끌던 줄에서 dragend 가 올라온다.
    const end = () => {
      fromPage.current = false
      setDocDrag(false)
      setDocOver(false)
    }
    window.addEventListener('dragstart', start)
    window.addEventListener('dragend', end)
    window.addEventListener('dragover', handle)
    window.addEventListener('drop', handle)
    window.addEventListener('dragleave', leave)
    return () => {
      window.removeEventListener('dragstart', start)
      window.removeEventListener('dragend', end)
      window.removeEventListener('dragover', handle)
      window.removeEventListener('drop', handle)
      window.removeEventListener('dragleave', leave)
    }
  }, [])

  /** 순서를 바꾸려고 끌고 있는 첨부(`url`). 끄는 동안 지나는 첨부의 자리로 바로 옮긴다. */
  const [moving, setMoving] = useState<string | null>(null)
  const move = (url: string, to: number) =>
    setFiles((prev) =>
      reorder(
        prev,
        prev.findIndex((f) => f.url === url),
        to,
      ),
    )

  const dispatch = () => {
    const text = body.trim()
    // 첨부만 보내는 메시지도 있다. 둘 다 없을 때만 막는다. 카드만으로는 서버가 거절해서 이유를 알린다.
    if (!text && files.length === 0) {
      if (doc) setError(DOC_ONLY)
      return
    }
    if (busy) return

    // 상한은 서버도 강제하지만, 넘겨 보내면 입력창을 비운 뒤에 거절당해 쓴 글이 사라진다.
    if (text.length > MAX_BODY_CHARS) {
      return setError(`메시지는 ${MAX_BODY_CHARS.toLocaleString()}자까지 보낼 수 있습니다.`)
    }

    // 소켓 전송은 응답이 없다. 닫혀 있으면 여기서 false 가 오고, 그때만 실패를 안다.
    // 서버가 거절하는 경우(멤버 아님 등)는 error 이벤트 → 토스트다(`useChatSocket`).
    const sent = sendMessage(channelId, {
      body: text,
      attachments: files.length > 0 ? files : undefined,
      doc_ref: doc?.id,
    })
    if (!sent) return setTriedOffline(true)
    markOnboarding('chat')

    // 보낸 뒤에 비운다. 못 보냈을 때 입력창을 되살릴 일이 없다.
    setError(null)
    setTriedOffline(false)
    setBody('')
    setDraft(channelId, '')
    setFiles([])
    setPreviews({})
    setDoc(null)
  }

  // 카드를 떼면 붙여 넣은 주소를 글 끝에 되돌린다. 주소를 링크 글로 보내는 길이 이것이다.
  // 고르거나 끌어 단 카드는 되돌릴 글이 없어 그냥 뗀다.
  const unpin = (url = doc?.url) => {
    if (!doc) return
    if (url) {
      const next = body.trim() ? `${body.trimEnd()} ${url}` : url
      setBody(next)
      setDraft(channelId, next)
    }
    setDoc(null)
  }

  // 고르거나 끌어 놓은 문서를 카드로 단다. 카드는 하나라 앞 카드는 떼고 바꾼다(붙여 넣은 주소면 글로 돌아온다).
  const attachDoc = (id: string) => {
    // 이미 단 문서면 그대로 둔다. 붙여 넣은 카드면 주소가 글로 돌아와 같은 문서가 두 번 실린다.
    if (doc?.id === id) return
    setError(null)
    unpin()
    setDoc({ id, url: null })
  }

  // 지워졌거나 열람 권한이 없는 문서는 서버가 카드를 거절한다. 미리 떼고 왜 주소로 바뀌었는지 알린다.
  // 효과가 아니라 렌더 중에 맞춘다(React 의 「이전 렌더의 값으로 상태 맞추기」). 떼면 `docGone` 이 꺼져 한 번만 돈다.
  // 고르거나 끌어 단 카드는 붙여 넣은 글이 없어 「링크 복사」 와 같은 문서 주소를 만들어 넣는다.
  if (docGone) {
    unpin(doc.url ?? docUrl(doc.id))
    setError('열 수 없는 문서라 카드 대신 주소로 넣었습니다.')
  }

  const change = (next: string) => {
    if (error === DOC_ONLY) setError(null)
    setBody(next)
    setDraft(channelId, next)
    onTyping()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    dispatch()
  }

  // 끊김 문구는 끊겨 있는 동안만 보인다. 다시 연결되면 저절로 사라진다.
  const shown = error ?? (triedOffline && !connected ? DISCONNECTED : null)

  // 끊겼다고 보내기 버튼을 잠그지 않는다. 잠그면 누른 사람은 아무 반응도 못 보고, Enter 로
  // 보낸 사람만 이유를 읽는다. 눌러 보고 실패 문구를 읽는 쪽으로 통일한다. 끊겼다는 사실
  // 자체는 헤더 배너가 이미 알린다(`ChatPage`).
  const busy = uploading > 0 || (doc !== null && docQuery.isPending)

  return (
    <>
      <form
        onSubmit={submit}
        // 사이드바 문서 줄을 끌어 놓으면 카드로 단다. 파일 끌기(창 전체가 받는다)·첨부 순서 끌기와는 싣는 종류가
        // 달라 갈린다. 끄는 동안 화면 오른쪽에 뜨는 「오른쪽에 열기」 칸(AppLayout, z-30)은 넓은 화면에서 입력창
        // 절반 넘게 덮으므로, 그동안만 입력창을 그 위(z-40)로 올린다. 입력창에 놓으면 카드, 그 밖의 칸에 놓으면
        // 오른쪽에 연다. 늘 올려 두지 않는 것은 상단바 메뉴(z-40)처럼 위에서 내려오는 층을 가리지 않으려고다.
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(DOC_DRAG_TYPE)) return
          e.preventDefault()
          setDocOver(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDocOver(false)
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes(DOC_DRAG_TYPE)) return
          // 트리 줄은 링크라 브라우저가 주소 글자도 싣는다. 입력칸에 그 글자가 떨어지지 않게 받는다.
          e.preventDefault()
          setDocOver(false)
          const id = safeDocId(e.dataTransfer.getData(DOC_DRAG_TYPE))
          if (id) attachDoc(id)
        }}
        // 캡처한 화면이나 탐색기에서 복사한 파일을 붙여 넣으면 첨부로 올린다. 글이 같이 든 클립보드
        // (엑셀 칸을 복사하면 글과 그림이 함께 온다)는 글로 붙게 둔다.
        // 붙여 넣은 글이 통째로 제니스 문서 주소 하나면 카드로 단다. 글 속에 섞인 주소는 글로 둔다(링크 칩).
        onPaste={(e) => {
          const data = e.clipboardData
          const pasted = data.getData('text/plain').trim()
          const docId = /\s/.test(pasted)
            ? null
            : safeDocId(docIdOf(internalPath(pasted, [location.origin, serverOrigin()]) ?? ''))
          if (docId) {
            e.preventDefault()
            setError(null)
            // 카드는 하나다. 앞 카드의 주소는 글로 되돌리고 새 카드로 바꾼다.
            unpin()
            return setDoc({ id: docId, url: pasted })
          }
          if (data.files.length === 0 || data.types.includes('text/plain')) return
          e.preventDefault()
          void pick(data.files)
        }}
        className={cn('border-line bg-surface border-t px-4 py-3', docDrag && 'relative z-40')}
      >
        <div className="mx-auto max-w-3xl">
          {dragging && (
            <p className="text-accent mb-2 text-xs">여기에 놓으면 이 대화에 파일이 붙습니다.</p>
          )}
          {docOver && (
            <p className="text-accent mb-2 text-xs">여기에 놓으면 이 대화에 문서가 붙습니다.</p>
          )}
          <div className="flex items-end gap-2">
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void pick(e.target.files)
                // 같은 파일을 다시 고를 수 있게 비운다.
                e.target.value = ''
              }}
            />
            <Button
              type="button"
              variant="secondary"
              aria-label="파일 붙이기"
              disabled={uploading > 0}
              onClick={() => picker.current?.click()}
              // 입력칸과 한 줄(items-end)일 때 밑선을 맞춘다. 입력칸은 44px(min-h-11) 행이다.
              // 폰 폭에서는 옆 버튼이 하나 더 있어 좌우 여백을 줄여 입력칸 자리를 남긴다.
              className="h-11 max-sm:px-3"
            >
              {uploading > 0 ? <Spinner /> : <Paperclip className="size-4" />}
            </Button>
            <Button
              type="button"
              variant="secondary"
              aria-label="문서 붙이기"
              onClick={() => setPickingDoc(true)}
              className="h-11 max-sm:px-3"
            >
              <FileText className="size-4" />
            </Button>

            {/* 첨부와 글을 테두리 하나로 감싼다. 입력칸 안에 사진이 든 모양이 되어 무엇을 보내는지 보인다. */}
            <div className="border-line bg-canvas focus-within:border-accent min-w-0 flex-1 rounded-lg border transition-colors">
              {(doc || files.length > 0) && (
                <ul className="flex flex-wrap gap-2 px-2.5 pt-2.5">
                  {doc && (
                    <li className="relative">
                      <DocCard docId={doc.id} preview className="mt-0" />
                      <button
                        type="button"
                        aria-label="문서 카드 떼기"
                        onClick={() => unpin()}
                        className="border-line bg-surface text-subtle hover:text-fg absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-full border"
                      >
                        <X className="size-3" />
                      </button>
                    </li>
                  )}
                  {files.map((file, index) => (
                    <li
                      key={file.url}
                      // 첨부끼리 끌어 순서를 바꾼다. 화면 안에서 시작한 끌기라 창의 파일 놓기는 비킨다(`fromPage`).
                      // 실어 보내는 값은 쓰지 않는다. 파이어폭스가 값이 없으면 끌기를 시작하지 않는다.
                      draggable={files.length > 1}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-zenith-attachment', file.url)
                        e.dataTransfer.effectAllowed = 'move'
                        setMoving(file.url)
                      }}
                      // 포인터가 이 첨부의 가로 가운데를 넘었을 때만 자리를 바꾼다. 닿자마자 바꾸면 넓은
                      // 파일 칩 위에서는 바꾼 뒤에도 포인터가 그 칩 위에 남아 순서가 왔다 갔다 한다.
                      onDragOver={(e) => {
                        if (!moving) return
                        e.preventDefault()
                        const from = files.findIndex((f) => f.url === moving)
                        const box = e.currentTarget.getBoundingClientRect()
                        const pastMiddle = e.clientX > box.left + box.width / 2
                        if (from < index ? pastMiddle : from > index && !pastMiddle)
                          move(moving, index)
                      }}
                      onDragEnd={() => setMoving(null)}
                      // 키보드로는 떼기 버튼에 초점을 두고 Alt+좌우 화살표.
                      onKeyDown={(e) => {
                        if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
                        e.preventDefault()
                        move(file.url, index + (e.key === 'ArrowLeft' ? -1 : 1))
                        // 뒤로 옮기면 React 가 이 줄을 뺐다 다시 꽂아 초점이 빠진다. 그대로 두면 이어 누른
                        // Alt+왼쪽이 브라우저의 뒤로 가기가 된다.
                        const button = e.currentTarget.querySelector('button')
                        requestAnimationFrame(() => button?.focus())
                      }}
                      title={
                        files.length > 1
                          ? `${file.name} · 끌거나 Alt+좌우 화살표로 순서 바꾸기`
                          : file.name
                      }
                      className={cn(
                        'relative',
                        files.length > 1 && 'cursor-grab',
                        moving === file.url && 'opacity-40',
                      )}
                    >
                      {previews[file.url] ? (
                        <img
                          src={previews[file.url]}
                          alt={file.name}
                          // 그림만 따로 끌리면 크롬이 파일 끌기로 친다. 줄째로 끌리게 둔다.
                          draggable={false}
                          className="border-line size-16 rounded-lg border object-cover"
                        />
                      ) : (
                        <div className="border-line bg-sunken text-muted flex h-16 max-w-40 flex-col justify-center gap-0.5 rounded-lg border px-2.5 text-xs">
                          <span className="flex items-center gap-1.5">
                            <Paperclip className="size-3 shrink-0" />
                            <span className="truncate">{file.name}</span>
                          </span>
                          <span className="text-subtle">{formatBytes(file.size)}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        aria-label={`${file.name} 떼기`}
                        onClick={() => setFiles((prev) => prev.filter((f) => f.url !== file.url))}
                        className="border-line bg-surface text-subtle hover:text-fg absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-full border"
                      >
                        <X className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="relative">
                <MentionTextarea
                  inputRef={input}
                  value={body}
                  onValueChange={change}
                  // Tab 으로 쓰던 글 앞에 `/ai ` 를 붙인다. 이미 붙어 있으면 원래대로 초점을 옮긴다.
                  // `/a` 까지 친 것은 이어서 채운다. 멘션 목록이 떠 있을 때의 Tab(사람 고르기)은
                  // MentionTextarea 가 먼저 받는다.
                  onKeyDown={(e) => {
                    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
                    if (e.nativeEvent.isComposing || isAiCommand(body)) return
                    e.preventDefault()
                    const text = body.trimStart()
                    change('/ai'.startsWith(text.toLowerCase()) ? '/ai ' : `/ai ${text}`)
                  }}
                  onScroll={(e) => {
                    if (chipLayer.current)
                      chipLayer.current.style.transform = `translateY(-${e.currentTarget.scrollTop}px)`
                  }}
                  aria-keyshortcuts="Tab"
                  people={mentionCandidates}
                  submitOnEnter
                  onSubmitEnter={dispatch}
                  rows={1}
                  aria-label={`${channelName}에 메시지 보내기`}
                  // 키보드가 있는 기기는 Tab 안내를 자리글로 둔다. 손가락 기기에는 Tab 키가 없어 방 이름 그대로.
                  // ponytail: 열 때 한 번만 본다. 태블릿에 키보드를 붙였다 떼는 경우는 따라가지 않는다.
                  placeholder={
                    window.matchMedia?.('(pointer: coarse)').matches
                      ? `${hash ? '#' : ''}${channelName}에 메시지 보내기…`
                      : 'Tab 을 누르면 /ai 가 입력됩니다'
                  }
                  // 테두리는 감싼 칸이 그린다. 높이는 그 테두리 2px 을 빼서 옆 버튼(44px)과 밑선을 맞춘다.
                  className="max-h-40 min-h-[calc(2.75rem-2px)] border-0 bg-transparent"
                />
                {/* textarea 는 글자 일부만 색을 못 바꾼다. 같은 글꼴·여백으로 `/ai` 자리에 칩을 덮어 그린다.
                칩은 맨 앞 커맨드라 앞의 빈칸·줄바꿈만 같이 그리면 자리가 맞는다(뒤 글의 줄바꿈과 무관).
                ponytail: 칩이 불투명해 커서가 `/ai` 글자 사이에 있으면 가려진다. */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 overflow-hidden px-3 py-2.5 text-sm break-words whitespace-pre-wrap pointer-coarse:text-base"
                >
                  <div ref={chipLayer}>
                    {isAiCommand(body) && (
                      <>
                        {body.slice(0, body.indexOf('/ai'))}
                        <span className="bg-accent-soft text-accent rounded-sm">/ai</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <Button
              type="submit"
              // 카드만 있을 때는 누를 수 있게 둔다. 눌러 보면 왜 못 보내는지 읽는다(`DOC_ONLY`).
              disabled={(!body.trim() && files.length === 0 && !doc) || busy}
              aria-label="보내기"
              className="h-11"
            >
              <Send className="size-4" />
            </Button>
          </div>
        </div>

        {shown && (
          <p role="alert" className="text-danger mx-auto mt-2 max-w-3xl text-xs">
            {shown}
          </p>
        )}
      </form>
      {/* 폼 밖에 둔다. 창은 body 로 빠져 그려져도 React 이벤트는 폼까지 올라와, 찾기 칸에 붙여 넣은 문서 주소가
        카드로 달려 버린다. */}
      {pickingDoc && (
        <DocLinkPicker
          onPick={(id) => {
            setPickingDoc(false)
            attachDoc(id)
            input.current?.focus()
          }}
          onClose={() => {
            setPickingDoc(false)
            input.current?.focus()
          }}
        />
      )}
    </>
  )
}
