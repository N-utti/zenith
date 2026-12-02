import { useRef, useState } from 'react'
import { FilePlus, FileText, Loader2, Paperclip, SendHorizontal, Wand2, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dropdown } from '@/components/ui/Dropdown'
import { Textarea } from '@/components/ui/Textarea'
import { useToast } from '@/components/ui/ToastContext'
import { isImage } from '@/features/chat/attachments'
import { useTree } from '@/features/docs/api'
import { ApiError } from '@/lib/api'
import { uploadAiAttachment } from './api'
import { canEdit } from './attachEdit'
import { AttachmentEditor } from './AttachmentEditor'
import { AI_TEMPLATES } from './catalog'
import { RefDocPicker } from './RefDocPicker'
import { MAX_ATTACHMENTS, MAX_REF_DOCS, SCOPE_ALL, topFolders } from './scope'
import type { AiAttachment, SentFile } from './types'

/** 서버가 읽는 형식(백엔드 #396, 사진은 #698). 서버가 확장자로 가르므로 고르는 창도 확장자로 거른다. */
const ATTACH_ACCEPT = '.txt,.md,.csv,.docx,.xlsx,.pdf,.hwpx,.png,.jpg,.jpeg,.gif,.webp'
/** 서버 상한. 넘는 파일은 올리기 전에 막는다(12MB 를 넘으면 서버 앞단이 사유 없이 끊는다). */
const ATTACH_MAX_BYTES = 10 * 1024 * 1024

/** 입력창의 첨부 칩. 방금 올린 것은 글자 수가 있고, 대화에서 되살린 것은 없다. */
type Chip = SentFile & Partial<Pick<AiAttachment, 'chars'>>

export function AiComposer({
  disabled,
  initialText = '',
  adopt,
  onSend,
}: {
  disabled: boolean
  /** ⌘K 팔레트에서 넘어온 검색어. 부모가 `key`로 리마운트시켜 채운다. */
  initialText?: string
  /**
   * 첨부 칩을 갈아 끼운다(`n` 이 오를 때마다). 대화를 다시 열면 마지막 질문에 실었던 첨부로,
   * 서버가 첨부를 거절하면(7일 지나 지워짐) 빈 목록으로. 안 비우면 다음 질문도 같은 422 다.
   */
  adopt: { n: number; files: SentFile[] }
  onSend: (prompt: string, scope: string | null, docs: string[], attachments: SentFile[]) => void
}) {
  const toast = useToast()
  const [text, setText] = useState(initialText)
  const tree = useTree().data
  const folders = topFolders(tree)
  const [picked, setPicked] = useState(SCOPE_ALL)
  // 고른 폴더가 목록에서 사라지면(지워짐, 서버 거절 뒤 트리를 다시 받음) 전체로 본다.
  const scope = folders.some((folder) => folder.id === picked) ? picked : SCOPE_ALL
  // 참고 문서는 보낸 뒤에도 남는다. 서버는 대화에 남기지 않아, 이어 묻는 질문에도 실어야 같은 문서를 본다.
  // 지워졌거나 근거 쓰기가 꺼진 문서(서버 거절 뒤 트리를 다시 받음)는 칩에서 빠진다. 폴더와 같은 규칙.
  const [pickedDocs, setPickedDocs] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const refDocs = pickedDocs.flatMap((id) => {
    const doc = tree?.docs.find((each) => each.id === id && each.ai_source)
    return doc ? [doc] : []
  })

  // 첨부도 보낸 뒤에 남는다(참고 문서와 같은 이유). 올리는 중에는 보내지 않는다. 첨부 없이 나가 버린다.
  // 되살린 첨부는 글자 수를 모른다(서버가 대화에 이름만 남긴다).
  // ponytail: 입력창이 새로 그려지면(⌘K 검색어) 칩이 마지막 질문의 첨부로 돌아간다. 그 사이 지우거나 붙인 것은
  // 잃는다. 거슬리면 칩 상태를 `AiPage` 로 올린다.
  const [attachments, setAttachments] = useState<Chip[]>(adopt.files)
  const [uploading, setUploading] = useState(0)
  // 이전 렌더 기억 패턴(effect 아님). 거절이면 서버가 어느 첨부를 거절했는지 몰라 전부 비운 목록이 온다.
  const [adopted, setAdopted] = useState(adopt.n)
  if (adopted !== adopt.n) {
    setAdopted(adopt.n)
    setAttachments(adopt.files)
  }
  const fileInput = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState<Chip | null>(null)
  const room = MAX_ATTACHMENTS - attachments.length - uploading

  const attach = (files: File[]) => {
    // 크기부터 거른다. 거절될 파일이 자리를 차지해 멀쩡한 파일이 빠지면 안 된다.
    const fits = files.filter((file) => {
      if (file.size <= ATTACH_MAX_BYTES) return true
      toast.error(`${file.name}: 10MB 이하 파일만 업로드할 수 있습니다.`)
      return false
    })
    if (fits.length > room) toast.info(`첨부는 ${MAX_ATTACHMENTS}개까지입니다.`)
    for (const file of fits.slice(0, Math.max(room, 0))) {
      setUploading((n) => n + 1)
      uploadAiAttachment(file)
        // 올리는 사이 칩이 갈아 끼워졌을 수 있다(다른 대화를 열었다). 자리가 없으면 버린다. 넘치면 422 다.
        .then((uploaded) =>
          setAttachments((list) => (list.length < MAX_ATTACHMENTS ? [...list, uploaded] : list)),
        )
        .catch((cause: unknown) =>
          toast.error(
            `${file.name}: ${cause instanceof ApiError && cause.message ? cause.message : '업로드하지 못했습니다.'}`,
          ),
        )
        .finally(() => setUploading((n) => n - 1))
    }
  }

  const send = () => {
    const prompt = text.trim()
    if (!prompt || disabled) return
    // 조용히 무시하면 보낸 줄 안다. 첨부 없이 나가는 것보다 기다리게 한다.
    if (uploading > 0) return toast.info('첨부를 올리는 중입니다. 다 올라가면 보내 주세요.')
    onSend(
      prompt,
      scope === SCOPE_ALL ? null : scope,
      refDocs.map((doc) => doc.id),
      attachments.map(({ id, name }) => ({ id, name })),
    )
    setText('')
  }
  return (
    <div className="shrink-0 px-5 pb-5">
      <div className="mx-auto max-w-3xl">
        {/* 템플릿 자동작성. 누르면 컴포저에 프롬프트를 채운다.
            폰에서는 꺾지 않고 옆으로 민다. 두 줄로 꺾이면 대화가 그만큼 좁아진다. 화면 끝까지 밀리게 여백을 걷는다.
            넘침을 자르면 키보드 초점 테두리도 잘려 위아래 자리(py-1)를 둔다. 데스크톱은 꺾으므로 자르지 않는다. */}
        <div className="-mx-5 mb-2 flex items-center gap-2 overflow-x-auto px-5 py-1 sm:mx-0 sm:mb-3 sm:flex-wrap sm:overflow-visible sm:p-0">
          <span className="text-subtle shrink-0 text-[11.5px] font-bold">템플릿으로 자동작성</span>
          {AI_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              onClick={() => setText(template.prompt)}
              className="border-line bg-surface text-muted hover:border-line-strong hover:text-fg flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] transition-colors"
            >
              <FileText className="size-3.5" />
              {template.label}
            </button>
          ))}
        </div>

        <div className="border-line bg-surface focus-within:border-line-strong rounded-xl border p-3 transition-colors">
          {refDocs.length > 0 && (
            <ul aria-label="참고 문서" className="mb-2 flex flex-wrap gap-1.5">
              {refDocs.map((doc) => (
                <li
                  key={doc.id}
                  className="border-line bg-canvas text-muted flex max-w-60 items-center gap-1 rounded-full border py-0.5 pr-1 pl-2 text-xs"
                >
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">{doc.title}</span>
                  <button
                    type="button"
                    onClick={() => setPickedDocs(pickedDocs.filter((id) => id !== doc.id))}
                    aria-label={`${doc.title} 제거`}
                    className="text-subtle hover:bg-surface-hover hover:text-fg grid size-5 shrink-0 cursor-pointer place-items-center rounded-full transition-colors"
                  >
                    <X className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {(attachments.length > 0 || uploading > 0) && (
            <ul aria-label="첨부" className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((file) => (
                <li
                  key={file.id}
                  title={file.name}
                  className="border-line bg-canvas text-muted flex max-w-60 items-center gap-1 rounded-full border py-0.5 pr-1 pl-2 text-xs"
                >
                  <Paperclip className="size-3.5 shrink-0" />
                  <span className="truncate">{file.name}</span>
                  {/* 서버가 뽑은 글자 수. 길면 앞부분만 읽힌다. 사진은 글자 수가 없다(그림으로 읽는다). */}
                  {isImage(file.name) ? (
                    <span className="text-subtle shrink-0">사진</span>
                  ) : (
                    file.chars !== undefined && (
                      <span className="text-subtle shrink-0">{file.chars.toLocaleString()}자</span>
                    )
                  )}
                  {canEdit(file.name) && (
                    <button
                      type="button"
                      onClick={() => setEditing(file)}
                      aria-label={`${file.name} AI로 수정`}
                      title="AI로 수정"
                      className="text-subtle hover:bg-surface-hover hover:text-fg grid size-5 shrink-0 cursor-pointer place-items-center rounded-full transition-colors"
                    >
                      <Wand2 className="size-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((list) => list.filter((each) => each.id !== file.id))
                    }
                    aria-label={`${file.name} 제거`}
                    className="text-subtle hover:bg-surface-hover hover:text-fg grid size-5 shrink-0 cursor-pointer place-items-center rounded-full transition-colors"
                  >
                    <X className="size-3" />
                  </button>
                </li>
              ))}
              {uploading > 0 && (
                <li
                  role="status"
                  className="border-line text-subtle flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
                >
                  <Loader2 className="size-3.5 animate-spin" />
                  업로드 중
                </li>
              )}
            </ul>
          )}
          {/* 바깥 박스가 이미 테두리를 갖고 있어, 여기서는 껍데기를 벗기고 글자만 둔다. */}
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            submitOnEnter
            onSubmitEnter={send}
            rows={2}
            // 서버 상한(ChatIn.message). 넘기면 422 인데 그 사유는 배열이라 화면에 일반 실패만 뜬다.
            maxLength={30000}
            // 화면 갈무리는 파일로 저장하지 않고 붙여넣는다. 파일이 든 붙여넣기는 첨부로 올린다.
            onPaste={(e) => {
              // 글이 같이 든 클립보드(엑셀 칸을 복사하면 글과 그림이 함께 온다)는 글로 붙게 둔다. 채팅 입력창과 같다.
              const data = e.clipboardData
              if (data.files.length === 0 || data.types.includes('text/plain')) return
              e.preventDefault()
              attach([...data.files])
            }}
            aria-label="AI에게 물어보기"
            placeholder="위키에 물어보거나, 템플릿으로 문서를 작성하세요"
            className="resize-none border-0 bg-transparent p-0 text-[13.5px] focus:border-0"
          />

          {/* 폰에서는 버튼을 아이콘만 남겨 한 줄에 둔다. 폭마다 다른 버튼이 다음 줄로 꺾였다.
              버튼 글자는 화면에서만 숨기고 읽기 프로그램에는 남긴다(sr-only).
              모델 이름은 두지 않는다. 서버가 정해 고를 수 없고, 직원이 보고 할 일이 없다. */}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Dropdown
              label="지식 소스:"
              value={scope}
              onChange={setPicked}
              options={[
                { value: SCOPE_ALL, label: '전체' },
                ...folders.map((folder) => ({ value: folder.id, label: folder.title })),
              ]}
            />
            <button
              type="button"
              onClick={() => setPicking(true)}
              aria-haspopup="dialog"
              className="border-line text-muted hover:border-line-strong hover:text-fg flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors"
            >
              <FilePlus className="size-3.5" />
              <span className="sr-only sm:not-sr-only">참고 문서</span>
              {refDocs.length > 0 && (
                <span className="text-subtle">
                  {refDocs.length}/{MAX_REF_DOCS}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={room <= 0}
              title="txt·md·csv·docx·xlsx·pdf·hwpx·사진(png·jpg·gif·webp), 10MB 까지. 7일 뒤 삭제됩니다."
              className="border-line text-muted hover:border-line-strong hover:text-fg flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Paperclip className="size-3.5" />
              <span className="sr-only sm:not-sr-only">첨부</span>
              {attachments.length > 0 && (
                <span className="text-subtle">
                  {attachments.length}/{MAX_ATTACHMENTS}
                </span>
              )}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept={ATTACH_ACCEPT}
              multiple
              hidden
              onChange={(e) => {
                attach([...(e.target.files ?? [])])
                // 같은 파일을 다시 골라도 바뀜이 일어나게 비운다.
                e.target.value = ''
              }}
            />
            <Button
              size="sm"
              onClick={send}
              disabled={disabled || uploading > 0 || text.trim().length === 0}
              className="ml-auto shrink-0"
            >
              <SendHorizontal className="size-4" />
              <span className="sr-only sm:not-sr-only">보내기</span>
            </Button>
          </div>
        </div>

        {/* 열 때마다 새로 그려 검색어를 비운다. */}
        {picking && (
          <RefDocPicker
            onClose={() => setPicking(false)}
            tree={tree}
            value={refDocs.map((doc) => doc.id)}
            onChange={setPickedDocs}
          />
        )}
        {editing && <AttachmentEditor file={editing} onClose={() => setEditing(null)} />}
      </div>
    </div>
  )
}
