import { ApiError } from '@/lib/api'
import type { DocTreeData, Folder } from '@/features/docs/types'
import type { AiMessage, SentFile } from './types'

/** 드롭다운의 "전체" 값. 서버에는 보내지 않는다(`scope: null`). 폴더 id 는 UUID 라 겹치지 않는다. */
export const SCOPE_ALL = 'all'

/**
 * 지식 소스로 고를 수 있는 폴더: 사이드바 트리(`GET /tree`)의 최상위 폴더(백엔드 #372).
 * 고르면 그 아래 모든 깊이의 문서만 근거가 되고 게시글은 빠진다.
 */
export function topFolders(tree: DocTreeData | undefined): Folder[] {
  return tree?.folders.filter((folder) => folder.parent_id === null) ?? []
}

/**
 * 서버가 범위의 폴더를 없다고 거절했는가(지워졌거나 권한 밖. 서버는 둘을 구분해 주지 않는다).
 * 문서 범위(`doc:<id>`)의 거절(없음·휴지통·근거 꺼짐)도 같은 모양이라 함께 걸린다.
 * 스키마 검증 실패(질문이 너무 김 등)도 같은 422 `VALIDATION` 이라 코드로는 못 가른다.
 * 그쪽은 사유(`detail`)가 배열이고 폴더 거절만 문자열이다.
 */
export function rejected(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 422 &&
    typeof (error.body as { detail?: unknown } | null)?.detail === 'string'
  )
}

/** 한 질문에 붙일 수 있는 참고 문서 수(백엔드 #394 `MAX_REF_DOCS`). 넘기면 422 다. */
export const MAX_REF_DOCS = 5

/** 한 질문에 붙일 수 있는 첨부 수(백엔드 #396 `MAX_ATTACHMENTS`). 넘기면 422 다. */
export const MAX_ATTACHMENTS = 3

/** 서버가 첨부를 두는 기간(백엔드 `ATTACH_TTL_DAYS`). 지나면 그 id 는 422 다. */
const ATTACH_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * 대화를 다시 열었을 때 입력창에 되살릴 첨부: 마지막 내 질문에 실었던 것.
 * AI 는 대화 기록에서 글만 다시 읽는다. 이어 묻는 질문에도 실어야 같은 파일·사진을 본다.
 * 7일이 지난 질문의 첨부는 서버에서 지워졌으니 되살리지 않는다(되살리면 다음 질문이 422 로 한 번 실패한다).
 * ponytail: 서버는 올린 시각부터 7일을 세는데 화면은 질문 시각만 안다. 며칠 전에 올려 여러 번 실은 첨부는
 * 되살아났다가 한 번 거절될 수 있다(그러면 칩을 비우고 첨부 없이 다시 묻는다). 정확히 하려면 서버가
 * 첨부마다 올린 시각을 내려줘야 한다.
 */
export function reusableFiles(messages: AiMessage[], now = Date.now()): SentFile[] {
  const last = messages.findLast((message) => message.role === 'user')
  if (!last?.attachments || now - Date.parse(last.createdAt) >= ATTACH_TTL_MS) return []
  return last.attachments
}

/**
 * 거절된 질문을 다시 보낼 때 뺄 것(같은 요청은 몇 번을 보내도 422 다). 폴더·참고 문서·첨부를 같이 보내면
 * 어느 쪽 거절인지 문구로만 갈린다. 문구는 서버(`routers/ai.py` 의 `_scope_folder`·`chat`·
 * `_attachments_source`)와 글자까지 같아야 한다.
 * 첨부 거절(7일 지나 지워짐)은 문구로 먼저 가른다. 나머지는 참고 문서가 없으면 문자열 거절은 폴더 탓뿐이라
 * 문구가 바뀌어도 풀린다. 폴더와 참고 문서가 다 있는데 문구가 바뀌었으면 참고 문서를 먼저 빼고, 다음 거절에서
 * 폴더를 뺀다. 둘 다 없으면 첨부 탓이다.
 */
export function dropOnRetry(
  scope: string | null,
  docs: string[],
  error: unknown,
  attachments: string[] = [],
): 'scope' | 'docs' | 'attachments' | null {
  if (!rejected(error)) return null
  const detail = ((error as ApiError).body as { detail: unknown }).detail
  if (
    attachments.length > 0 &&
    (detail === '없는 첨부입니다.' || detail === `첨부는 ${MAX_ATTACHMENTS}개까지입니다.`)
  )
    return 'attachments'
  if (scope && (docs.length === 0 || detail === '없는 폴더입니다.')) return 'scope'
  if (docs.length > 0) return 'docs'
  return attachments.length > 0 ? 'attachments' : null
}
