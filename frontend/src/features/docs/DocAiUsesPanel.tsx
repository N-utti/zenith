import { useId, useState } from 'react'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { Avatar } from '@/components/ui/Avatar'
import { Spinner } from '@/components/ui/Spinner'
import { useToast } from '@/components/ui/ToastContext'
import { AiMarkdown } from '@/features/ai/AiMarkdown'
import { hueOf } from '@/lib/avatar'
import { copyText } from '@/lib/clipboard'
import { cn } from '@/lib/cn'
import { formatRelative } from '@/lib/datetime'
import type { Schema } from '@/types'
import { aiUseLabel } from './aiActions'
import { useAiUses } from './api'

type DocUse = Schema<'DocUseOut'>

/**
 * 이 문서에서 누가 언제 어떤 AI 를 썼는지(백엔드 README 82). 결과 글은 서버가 쓴 사람에게만 주므로
 * 내 기록만 펼쳐진다. 남의 기록은 서버가 `result` 를 비워 보내 줄만 보인다.
 */
export function DocAiUsesPanel({ docId }: { docId: string }) {
  const { data, isPending, isError } = useAiUses(docId)
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {isPending && (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      )}
      {isError && (
        <p className="text-subtle px-3 py-8 text-center text-sm">AI 기록을 불러오지 못했습니다.</p>
      )}
      {data && data.items.length === 0 && (
        <p className="text-subtle px-3 py-8 text-center text-sm">
          아직 이 문서에서 AI 를 쓴 기록이 없습니다.
        </p>
      )}
      {data && data.items.length > 0 && (
        <>
          <p className="text-subtle mb-2 px-1 text-xs">결과 글은 쓴 사람만 볼 수 있습니다.</p>
          <ul className="space-y-1">
            {data.items.map((use) => (
              <UseRow
                key={use.id}
                use={use}
                open={openId === use.id}
                onToggle={() => setOpenId(openId === use.id ? null : use.id)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function UseRow({ use, open, onToggle }: { use: DocUse; open: boolean; onToggle: () => void }) {
  // 결과가 있는 것(서버가 내 기록에만 준다)만 펼친다.
  const result = use.result ?? null
  const bodyId = useId()
  const head = (
    <>
      <Avatar name={use.user.name} hue={hueOf(use.user.id)} />
      <div className="min-w-0 flex-1">
        <p className="text-fg text-sm font-semibold">
          {use.user.name}
          <span className="text-subtle ml-2 text-xs font-normal">
            {formatRelative(use.created_at)}
          </span>
        </p>
        <p className="text-fg text-[15px]">{aiUseLabel(use.kind)}</p>
      </div>
    </>
  )

  return (
    <li>
      {result === null ? (
        <div className="flex gap-3 px-2 py-1.5">{head}</div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className="hover:bg-surface-hover flex w-full cursor-pointer items-start gap-3 rounded-lg px-2 py-1.5 text-left transition-colors"
        >
          {head}
          <ChevronDown
            className={cn(
              'text-subtle mt-1 size-4 shrink-0 transition-transform',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      )}
      {open && result !== null && (
        // 좁은 패널(320px)이라 아바타 아래로 들이지 않고 줄 폭을 다 쓴다.
        <div id={bodyId} className="border-line mx-2 mt-1 mb-2 rounded-lg border p-3">
          {use.question && (
            <p className="text-muted mb-2 text-sm whitespace-pre-wrap">{use.question}</p>
          )}
          {/* 서버는 각주 카드를 저장하지 않고 각주 표식(`[[n]]`)도 벗겨 남긴다. 그래서 `cite` 를 주지 않는다. */}
          <AiMarkdown text={result} className="text-[15px] leading-[1.75]" />
          <CopyButton text={result} />
        </div>
      )}
    </li>
  )
}

/** 결과 글 복사. 각주 표식은 뺀다(`Conversation` 의 답변 복사와 같다). */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const toast = useToast()
  const copy = () =>
    void copyText(text.replace(/\[\[\d+\]\]/g, '')).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      },
      () => toast.error('결과 글을 복사하지 못했습니다.'),
    )
  return (
    <button
      type="button"
      onClick={copy}
      className="text-subtle hover:text-fg mt-3 flex cursor-pointer items-center gap-1.5 text-[11.5px] transition-colors"
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? '복사됨' : '복사'}
    </button>
  )
}
