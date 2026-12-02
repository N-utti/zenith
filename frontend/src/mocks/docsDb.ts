import type {
  DocComment,
  DocSummary,
  DocTreeData,
  DocVersion,
  DocVersionSnapshot,
  Folder,
} from '@/features/docs/types'
import type { RecentDoc } from '@/features/home/types'
import { ROLE_RANK, type User } from '@/types'
import { uuid } from '@/lib/uuid'
import { demoSnapshots } from './demoVersions'

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

/**
 * 폴더. 문서는 폴더에만 담긴다(문서끼리 겹치지 않는다).
 *
 * 실제 서버도 같은 모양이다. `sort` 는 같은 부모 안에서의 순서이고 작은 것이 위다.
 */
export const FOLDERS: Folder[] = [
  {
    id: 'f-1',
    parent_id: null,
    title: '회사 위키',
    sort: 0,
    min_role: 'member',
    allowed_users: [],
    owner_id: null,
    pinned_at: null,
  },
  {
    id: 'f-2',
    parent_id: null,
    title: '회의록',
    sort: 1,
    min_role: 'member',
    allowed_users: [],
    owner_id: null,
    pinned_at: null,
  },
  {
    id: 'f-3',
    parent_id: 'f-1',
    title: '제품',
    sort: 0,
    min_role: 'member',
    allowed_users: [],
    owner_id: null,
    // 임원이 상단에 고정한 폴더(백엔드 README 81). 사이드바 맨 위 「고정」 묶음을 목에서 보려고 둔다.
    pinned_at: minutesAgo(3 * 1440),
  },
  {
    id: 'f-4',
    parent_id: null,
    title: '주간 업무보고',
    sort: 2,
    min_role: 'member',
    allowed_users: [],
    owner_id: null,
    pinned_at: null,
  },
]

/**
 * 문서 메타. 본문은 여기 없다: Y.Doc(IndexedDB)에 있다.
 *
 * 실제 서버도 같은 모양이 된다. 본문은 Yjs 업데이트로 보관하고, 목록·검색용
 * 제목과 수정시각만 별도 테이블에 투영해 둔다.
 */
export const DOCS: DocSummary[] = [
  {
    id: 'd-0',
    folder_id: 'f-1',
    title: '온보딩 안내',
    updated_at: minutesAgo(40),
    updated_by: { id: 'u-2', name: '정성운' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: minutesAgo(7 * 1440),
    sort: 0,
  },
  {
    id: 'd-1',
    folder_id: 'f-3',
    title: '2026 하반기 제품 로드맵',
    updated_at: minutesAgo(12),
    updated_by: { id: 'u-2', name: '정성운' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-2',
    folder_id: 'f-2',
    title: '근태 모듈 설계서 v0.3 리뷰 노트',
    updated_at: minutesAgo(95),
    updated_by: { id: 'u-1', name: '진수연' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-3',
    folder_id: 'f-2',
    title: '주간 개발 회의록 (8월 4주차)',
    updated_at: minutesAgo(300),
    updated_by: { id: 'u-4', name: '장지윤' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-4',
    folder_id: 'f-3',
    title: 'RAG 권한 필터 설계 메모',
    updated_at: minutesAgo(1500),
    updated_by: { id: 'u-7', name: '김혜리' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-5',
    folder_id: 'f-1',
    title: '휴가·연차 정책 확인 메모',
    updated_at: minutesAgo(2900),
    updated_by: { id: 'u-1', name: '진수연' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-6',
    folder_id: 'f-4',
    title: '주간 업무보고 (9월 5주차)',
    updated_at: minutesAgo(60),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  // 지난주들. 사이드바는 폴더마다 최근 5개만 펼친다(DocTree `PREVIEW_DOCS`). 넘치는 모양을 보려고 둔다.
  {
    id: 'd-7',
    folder_id: 'f-4',
    title: '주간 업무보고 (9월 4주차)',
    updated_at: minutesAgo(7 * 1440),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-8',
    folder_id: 'f-4',
    title: '주간 업무보고 (9월 3주차)',
    updated_at: minutesAgo(14 * 1440),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-9',
    folder_id: 'f-4',
    title: '주간 업무보고 (9월 2주차)',
    updated_at: minutesAgo(21 * 1440),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-10',
    folder_id: 'f-4',
    title: '주간 업무보고 (9월 1주차)',
    updated_at: minutesAgo(28 * 1440),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  {
    id: 'd-11',
    folder_id: 'f-4',
    title: '주간 업무보고 (8월 5주차)',
    updated_at: minutesAgo(35 * 1440),
    updated_by: { id: 'u-8', name: '성예림' },
    deleted_at: null,
    ai_source: true,
    locked: false,
    pinned_at: null,
    sort: 0,
  },
  // 임원이 잠근 문서(백엔드 #619). 읽기·댓글만 되는 화면을 목에서 보려고 둔다.
  {
    id: 'd-12',
    folder_id: 'f-1',
    title: '취업규칙',
    updated_at: minutesAgo(90 * 1440),
    updated_by: { id: 'u-2', name: '정성운' },
    deleted_at: null,
    ai_source: true,
    locked: true,
    pinned_at: null,
    sort: 0,
  },
]

/** Y.Doc이 비어 있을 때만 한 번 심는 초안. */
export const DOC_SEEDS: Record<string, string> = {
  'd-12': `
    <h2>제1장 총칙</h2>
    <p>이 규칙은 회사와 직원의 근로 조건과 복무에 관한 사항을 정한다.</p>
    <h2>제2장 근무</h2>
    <p>근무 시간은 09:00-18:00 으로 하고, 휴게 시간은 12:00-13:00 으로 한다.</p>
  `,
  'd-1': `
    <h2>목표</h2>
    <p>흩어진 업무 대화와 문서를 사내 서버 하나로 모은다. 외부 SaaS 구독과 데이터 유출 경로를 함께 없앤다.</p>
    <h2>마일스톤</h2>
    <ul>
      <li><strong>M1 코어</strong>: 인증, 문서 CRUD, 실시간 공동편집, 댓글</li>
      <li><strong>M2 커뮤니케이션</strong>: 채팅, 알림, 홈 대시보드, 통합검색</li>
      <li><strong>M3 AI</strong>: 로컬 LLM, 위키 RAG, 인라인 AI</li>
      <li><strong>M4 마감</strong>: 등급별 게시판, 앱 패키징, 파일럿</li>
    </ul>
    <blockquote><p>근태는 아직 로드맵에 자리가 없다. 순개발량 약 14일 추정.</p></blockquote>
  `,
  'd-2': `
    <p>설계서 v0.3에서 바뀐 전제를 정리한다.</p>
    <h2>출퇴근 시각을 기록하지 않는다</h2>
    <p>출입 단말을 연동하지 않고 앱 출퇴근 버튼도 두지 않는다. 전 직원이 <strong>주 5일 09~18시 고정 근무</strong>이므로 평일의 기본 상태는 "정상 근무 8시간"이라는 상수다.</p>
    <p>그래서 근태가 기록하는 것은 예외뿐이다: 휴가·재택·외근·출장·연장근로를 신청하고 팀장이 승인한다.</p>
    <h2>확인이 필요한 것</h2>
    <ol>
      <li>실근로시간을 기록하지 않으면 주 52시간을 명목값으로만 볼 수 있음: 노무사 확인 필요</li>
      <li>취업규칙상 시업·종업 시각이 09~18시와 맞는지</li>
      <li>팀 개념이 없어 lead의 조회 범위를 정할 수 없음: teams 테이블 선행 필요</li>
    </ol>
  `,
  'd-3': `
    <h2>진행 상황</h2>
    <ul>
      <li>프론트엔드 스캐폴딩 완료. 앱 셸과 홈 대시보드 동작</li>
      <li>백엔드 미착수: 목 API로 선행 개발 중</li>
    </ul>
    <h2>논의</h2>
    <p>Yjs 커서 동기화에서 간헐적 이슈. 재현 조건 확인 필요.</p>
    <h2>다음 주</h2>
    <p>문서 모듈 에디터, FastAPI 인증 엔드포인트.</p>
  `,
  'd-4': `
    <p>RAG 답변에 권한 밖 문서가 근거로 섞이면 안 된다.</p>
    <h2>접근</h2>
    <p>벡터 검색 <em>이후</em>가 아니라 <em>이전</em>에 거른다. 검색 쿼리에 사용자의 열람 가능 문서 ID를 조건으로 넣는다.</p>
    <p>검색 후 필터링은 top-k가 권한 밖 문서로 채워지면 답변 품질이 무너진다.</p>
  `,
  'd-5': `
    <p>연차 산정을 붙이기 전에 인사 확인이 필요한 항목들.</p>
    <ul>
      <li>부여 기준: 입사일 기준인가, 회계연도(1/1) 일괄인가</li>
      <li>반차 운영 단위: 오전/오후 반차만인가, 시간 단위도 쓰는가</li>
      <li>결근 확정 절차: 누가 언제 입력하는가 (출근율·연차에 직결)</li>
    </ul>
    <p>부여 기준이 정해져야 <code>leave_balances.grant_basis</code>의 기본값을 잡을 수 있다.</p>
  `,
  // 문서 안 AI 의 "주간 보고" 템플릿(templateBlocks.ts)과 같은 칸의 표를 채운 모양. 빈 줄은 사람 수만큼 줄였다.
  'd-6': `
    <h2>업무 현황</h2>
    <table><tbody>
      <tr><th>부서명</th><th>전주 진행 완료 사항</th><th>금주 진행 예정 사항</th><th>예정 완료 기한</th><th>요청사항</th></tr>
      <tr><td>회계팀 성예림</td><td>1. 금감원 CPC 지원 보고<br>2. 직원 필수교육(자금세탁방지교육) 자료 찾기</td><td>1. 통장 정리 후 회계사무실 전달<br>2. 재무제표 완료되는 대로 월·분기 보고서 금감원 제출<br>3. 분기 보고서 홈페이지 게시<br>4. 급여대장 작성 및 회계사무실 전달</td><td>10/6<br>10/12<br>10/12<br>10/6</td><td></td></tr>
      <tr><td>펀드팀 김다인</td><td></td><td></td><td></td><td></td></tr>
      <tr><td>펀드팀 안재호</td><td></td><td></td><td></td><td></td></tr>
      <tr><td>디지털 리서치팀</td><td></td><td></td><td></td><td></td></tr>
      <tr><td>인프라 유치팀</td><td></td><td></td><td></td><td></td></tr>
    </tbody></table>
  `,
}

const comments: Record<string, DocComment[]> = {
  // 멘션 알림 목(notificationsDb n-1·n-4)이 가리키는 댓글. 알림을 누르면 이 댓글로 간다.
  'd-1': [
    {
      id: 'dc-1',
      block_id: null,
      author: { id: 'u-2', name: '정성운' },
      body: '예산 표에 근거 자료 링크 걸어주세요 @김철성',
      created_at: minutesAgo(34),
      edited_at: null,
    },
  ],
  'd-3': [
    {
      id: 'dc-2',
      block_id: null,
      author: { id: 'u-1', name: '진수연' },
      body: '회의록에 결정사항 정리해 뒀습니다 @정성운',
      created_at: minutesAgo(1400),
      edited_at: null,
    },
  ],
  'd-2': [
    {
      id: 'cm-1',
      block_id: null,
      author: { id: 'u-2', name: '정성운' },
      body: '퇴근 미기록을 결근으로 보지 않는다는 부분, 노무사 검토 때 꼭 짚어야 합니다.',
      created_at: minutesAgo(240),
      edited_at: null,
    },
    {
      id: 'cm-2',
      block_id: null,
      author: { id: 'u-1', name: '진수연' },
      body: '동의합니다. 홈 위젯에도 "미확정"으로 표기하도록 반영해 뒀어요.',
      created_at: minutesAgo(180),
      edited_at: null,
    },
  ],
}

let nextId = 100

export function listDocs(query: string): DocSummary[] {
  const q = query.trim().toLowerCase()
  const alive = DOCS.filter((doc) => !doc.deleted_at)
  const matched = q ? alive.filter((doc) => doc.title.toLowerCase().includes(q)) : alive
  return [...matched].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}

/**
 * 휴지통(`GET /trash`). 지운 지 최근 순, 같은 시각이면 id 순. 서버와 같은 정렬이다.
 * 살아 있는 문서 목록(`/tree`·`/docs`)의 여집합이라 겹치지 않는다.
 */
/** 휴지통. 사람을 주면 그 사람이 볼 수 있는 폴더의 문서만(백엔드 `list_trash` 도 `visible_folder_ids` 로 거른다). */
export function listTrash(limit: number, user?: Pick<User, 'id' | 'role'>): DocSummary[] {
  return DOCS.filter((doc) => doc.deleted_at && (!user || canViewFolder(user, doc.folder_id)))
    .sort(
      (a, b) => (b.deleted_at ?? '').localeCompare(a.deleted_at ?? '') || a.id.localeCompare(b.id),
    )
    .slice(0, limit)
}

/**
 * 홈 한 벌의 최근 문서. 백엔드 `RecentDoc` 과 같은 모양이다. 문서 목록의 `DocSummary` 와 달리
 * 폴더 경로(`path`)가 실려 있다.
 */
export function recentDocs(user: User, limit: number): RecentDoc[] {
  const alive = listDocs('')
  // 내가 마지막으로 손댄 문서가 먼저다. 하나도 없으면(신입) 전사 최근으로 채운다.
  const mine = alive.filter((doc) => doc.updated_by?.id === user.id)
  return (mine.length > 0 ? mine : alive).slice(0, limit).map((doc) => ({
    id: doc.id,
    title: doc.title,
    path: folderPath(doc.folder_id),
    updated_at: doc.updated_at,
    updated_by: doc.updated_by,
  }))
}

/** 최상위부터의 폴더 이름. 고리가 있어도 멈춘다. */
function folderPath(folderId: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  let current = findFolder(folderId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    names.unshift(current.title)
    current = current.parent_id ? findFolder(current.parent_id) : undefined
  }
  return names
}

/** 폴더와 그 조상들. 고리가 있어도 끝난다. */
function* withAncestors(folderId: string): Generator<Folder> {
  const seen = new Set<string>()
  let current = findFolder(folderId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    yield current
    current = current.parent_id ? findFolder(current.parent_id) : undefined
  }
}

/**
 * 이 폴더를 볼 수 있는가(백엔드 #421 `acl.py`). 폴더와 모든 조상 각각에서 등급이 기준 이상이거나
 * 지정한 사람이어야 한다. 임원은 등급이 가장 높아 전부 본다.
 */
export function canViewFolder(user: Pick<User, 'id' | 'role'>, folderId: string): boolean {
  for (const folder of withAncestors(folderId)) {
    // 개인 폴더(백엔드 README 72·74)는 주인과 주인이 고른 사람만. 등급은 보지 않는다(임원도 못 본다).
    if (folder.owner_id) {
      if (folder.owner_id !== user.id && !folder.allowed_users.includes(user.id)) return false
      continue
    }
    const byRole = (ROLE_RANK[user.role] ?? 0) >= (ROLE_RANK[folder.min_role] ?? 99)
    if (!byRole && !folder.allowed_users.includes(user.id)) return false
  }
  return true
}

/** 「전원 열람」이 아닌 폴더(자기나 조상에 등급·사람 지정). 이런 폴더를 오가는 이동은 임원만. */
export function isRestricted(folderId: string): boolean {
  for (const folder of withAncestors(folderId)) {
    // 개인 폴더는 볼 사람이 있어도 세지 않는다. 그 안의 이동은 임원이 아니라 주인의 일이다(README 74).
    if (folder.owner_id) return false
    if (folder.min_role !== 'member' || folder.allowed_users.length) return true
  }
  return false
}

/** 이 폴더가 든 개인 폴더(백엔드 `acl.private_root`). 개인 폴더 밖이면 `undefined`. */
export function privateRoot(folderId: string | null): Folder | undefined {
  if (!folderId) return undefined
  for (const folder of withAncestors(folderId)) if (folder.owner_id) return folder
  return undefined
}

/** 사이드바 트리 한 벌. 휴지통에 든 문서는 빼고, 사람을 주면 그 사람이 볼 수 있는 것만 준다. */
export function docTree(user?: Pick<User, 'id' | 'role'>): DocTreeData {
  const visible = (folderId: string) => !user || canViewFolder(user, folderId)
  return {
    folders: FOLDERS.filter((folder) => visible(folder.id)),
    // 문서는 `sort`·이름 순이다(백엔드 README 84).
    docs: DOCS.filter((doc) => !doc.deleted_at && visible(doc.folder_id)).sort(
      (a, b) => a.sort - b.sort || a.title.localeCompare(b.title),
    ),
  }
}

/**
 * 한 폴더(null 은 최상위) 바로 아래의 순서를 적힌 대로 1부터 매긴다(`PUT /tree/order`, 백엔드 README 84).
 * 틀린 것이 하나라도 있으면 아무것도 안 바꾸고 이유를 돌려준다(422). 안 적힌 것은 그대로다.
 * 최상위의 남의 개인 폴더는 적어도 자리를 바꾸지 않는다.
 */
export function reorderTree(
  user: Pick<User, 'id' | 'role'>,
  parentId: string | null,
  folderIds: string[],
  docIds: string[],
): string | null {
  if (parentId !== null && (!findFolder(parentId) || !canViewFolder(user, parentId)))
    return '없는 폴더입니다.'
  if (parentId === null && docIds.length) return '최상위에는 문서가 없습니다.'
  if (new Set(folderIds).size !== folderIds.length || new Set(docIds).size !== docIds.length)
    return '같은 것을 두 번 적었습니다.'
  // 바꿀 것이 없으면 그대로 204(서버와 같다).
  if (!folderIds.length && !docIds.length) return null
  const folders = folderIds.map(findFolder)
  const docs = docIds.map(findDoc)
  const okFolders = folders.every(
    (f) => f && f.parent_id === parentId && canViewFolder(user, f.id),
  )
  const okDocs = docs.every(
    (d) => d && !d.deleted_at && d.folder_id === parentId && canViewFolder(user, d.folder_id),
  )
  if (!okFolders || !okDocs) return '그 폴더 바로 아래에 있는 것만 적을 수 있습니다.'
  folders.forEach((f, i) => {
    if (f && !(f.owner_id && f.owner_id !== user.id)) f.sort = i + 1
  })
  docs.forEach((d, i) => {
    if (d) d.sort = i + 1
  })
  return null
}

export function findFolder(id: string): Folder | undefined {
  return FOLDERS.find((folder) => folder.id === id)
}

export function createFolder(input: {
  title: string
  parent_id?: string | null
  sort?: number
  /** 개인 폴더의 주인과 같이 볼 사람(백엔드 README 72·74). */
  owner_id?: string | null
  allowed_users?: string[]
}): Folder {
  const folder: Folder = {
    id: `f-${uuid()}`,
    parent_id: input.parent_id ?? null,
    title: input.title,
    sort: input.sort ?? 0,
    // 백엔드 #421 열람 권한. 새 폴더는 누구나 보고 지정 열람자가 없다.
    min_role: 'member',
    allowed_users: input.allowed_users ?? [],
    owner_id: input.owner_id ?? null,
    pinned_at: null,
  }
  FOLDERS.push(folder)
  return folder
}

export function updateFolder(
  folder: Folder,
  input: {
    title?: string
    parent_id?: string | null
    sort?: number
    min_role?: Folder['min_role']
    allowed_users?: string[]
    pinned?: boolean
  },
): Folder {
  if (input.title !== undefined) folder.title = input.title
  // 이미 고정된 것을 또 고정해도 시각은 그대로다(백엔드 README 81).
  if (input.pinned !== undefined)
    folder.pinned_at = input.pinned ? (folder.pinned_at ?? new Date().toISOString()) : null
  if (input.min_role !== undefined) folder.min_role = input.min_role
  // 서버는 문자열 순으로 정렬해 준다.
  if (input.allowed_users !== undefined)
    folder.allowed_users = [...new Set(input.allowed_users)].sort()
  // 다른 부모로 옮기면 순서는 0 이다. 같은 요청에 `sort` 를 주면 그 값(백엔드 README 84).
  if (input.parent_id !== undefined && input.parent_id !== folder.parent_id) folder.sort = 0
  if (input.parent_id !== undefined) folder.parent_id = input.parent_id
  if (input.sort !== undefined) folder.sort = input.sort
  return folder
}

/**
 * 폴더를 지운다. **비어 있어야 한다.** 못 지우면 이유를, 지웠으면 `null` 을 돌려준다.
 *
 * 휴지통에 든 문서도 그 폴더의 것이다. 폴더가 없어지면 되살릴 자리가 없다(문서는 폴더 안에만
 * 있을 수 있다). 트리에는 안 보이므로 이유를 따로 가른다.
 */
export function removeFolder(folder: Folder): 'not_empty' | 'has_trashed' | null {
  const inside = DOCS.filter((doc) => doc.folder_id === folder.id)
  if (FOLDERS.some((f) => f.parent_id === folder.id) || inside.some((doc) => !doc.deleted_at)) {
    return 'not_empty'
  }
  if (inside.length > 0) return 'has_trashed'
  FOLDERS.splice(FOLDERS.indexOf(folder), 1)
  return null
}

/** 폴더를 자기 자손 아래로 옮기면 트리에서 통째로 사라진다. 서버도 막는 자리다. */
export function isDescendantFolder(folderId: string, maybeAncestorId: string): boolean {
  const seen = new Set<string>()
  let current = findFolder(folderId)
  while (current && !seen.has(current.id)) {
    if (current.id === maybeAncestorId) return true
    seen.add(current.id)
    current = current.parent_id ? findFolder(current.parent_id) : undefined
  }
  return false
}

export function findDoc(id: string): DocSummary | undefined {
  return DOCS.find((doc) => doc.id === id)
}

/** 휴지통으로. 이미 들어가 있으면 시각을 다시 찍지 않는다(백엔드와 같다). */
export function trashDoc(doc: DocSummary, user: User): void {
  if (doc.deleted_at) return
  doc.deleted_at = new Date().toISOString()
  doc.updated_by = { id: user.id, name: user.name }
}

export function untrashDoc(doc: DocSummary, user: User): DocSummary {
  doc.deleted_at = null
  doc.updated_at = new Date().toISOString()
  doc.updated_by = { id: user.id, name: user.name }
  return doc
}

/**
 * 영구 삭제. 버전·댓글까지 같이 지운다.
 *
 * 백엔드 `_purge` 는 여기에 더해 AI 색인을 지우고, 채팅에 붙은 문서 카드 참조를 풀고,
 * 공동편집 릴레이의 접속자를 끊는다. 목에는 그 셋이 없어 흉내 낼 대상이 아니다.
 */
export function purgeDoc(id: string): void {
  const index = DOCS.findIndex((doc) => doc.id === id)
  if (index >= 0) DOCS.splice(index, 1)
  delete versions[id]
  delete comments[id]
}

export function createDoc(
  user: User,
  folderId: string,
  title: string,
  aiSource = true,
): DocSummary {
  const doc: DocSummary = {
    // 새로고침해도 겹치지 않아야 한다. 브라우저 IndexedDB 가 문서 id 로 본문을 남기므로
    // 카운터를 쓰면 두 번째로 만든 문서에 이전 본문이 뜬다.
    id: `d-${uuid()}`,
    folder_id: folderId,
    title,
    updated_at: new Date().toISOString(),
    updated_by: { id: user.id, name: user.name },
    deleted_at: null,
    ai_source: aiSource,
    locked: false,
    pinned_at: null,
    sort: 0,
  }
  DOCS.unshift(doc)
  return doc
}

/** 제목의 원천은 Y.Doc이다. 여기 반영하는 건 목록·검색용 투영일 뿐이다. */
export function touchDoc(
  id: string,
  user: User,
  input: {
    title?: string
    folder_id?: string
    ai_source?: boolean
    locked?: boolean
    pinned?: boolean
  },
): DocSummary | undefined {
  const doc = findDoc(id)
  if (!doc) return undefined
  // 고정도 내용 변경이 아니다. 또 고정해도 시각은 그대로다(백엔드 README 81).
  if (input.pinned !== undefined)
    doc.pinned_at = input.pinned ? (doc.pinned_at ?? new Date().toISOString()) : null
  // 잠금도 내용 변경이 아니다(백엔드 #619, 수정 시각을 그대로 둔다).
  if (input.locked !== undefined) doc.locked = input.locked
  // 「AI 근거로 쓰기」 스위치는 내용 변경이 아니다. 백엔드도 수정 시각과 수정한 사람을 그대로 둔다.
  if (input.ai_source !== undefined) doc.ai_source = input.ai_source
  // 빈 본문으로 최근 문서 순서를 흔들지 않는다. 백엔드도 아무것도 안 바꾸고 그대로 준다.
  if (input.title === undefined && input.folder_id === undefined) return doc
  if (input.title !== undefined) doc.title = input.title
  // 다른 폴더로 옮기면 순서는 0(그 폴더 맨 위, 이름순)이다(백엔드 README 84).
  if (input.folder_id !== undefined && input.folder_id !== doc.folder_id) doc.sort = 0
  if (input.folder_id !== undefined) doc.folder_id = input.folder_id
  doc.updated_at = new Date().toISOString()
  doc.updated_by = { id: user.id, name: user.name }
  return doc
}

// ── 버전 기록 ────────────────────────────────────────────────

const versions: Record<string, DocVersionSnapshot[]> = {}

/**
 * 같은 사람이 이어서 편집하는 동안 생기는 스냅샷을 하나로 접는 시간.
 * 접지 않으면 타이핑을 멈출 때마다 버전이 쌓여 기록을 읽을 수 없게 된다.
 */
const COALESCE_MS = 3 * 60_000

/**
 * 버전 기록을 기다리지 않고 볼 수 있게, 이 문서는 목록을 처음 받을 때 지어낸 버전 넷을 깐다
 * (`demoVersions.ts`). 실제 편집으로 생긴 버전보다 오래된 것으로 앞에 끼운다.
 */
const DEMO_VERSIONS_DOC = 'd-1'
let demoSeeded = false

function seedDemoVersions() {
  const authors = [
    { id: 'u-2', name: '정성운' },
    { id: 'u-1', name: '진수연' },
    { id: 'u-4', name: '장지윤' },
    { id: 'u-1', name: '진수연' },
  ]
  const hoursAgo = [72, 26, 5, 1]
  const seeded = demoSnapshots().map((snapshot, index) => ({
    id: `v-demo-${index}`,
    created_at: new Date(Date.now() - hoursAgo[index] * 3_600_000).toISOString(),
    author: authors[index],
    snapshot,
    label: null,
  }))
  if (seeded.length === 0) return
  demoSeeded = true
  ;(versions[DEMO_VERSIONS_DOC] ??= []).unshift(...seeded)
}

/** 최신순. **스냅샷은 싣지 않는다**(백엔드 `VersionMeta`). 내용은 `/restore` 로 한 건씩. */
export function listVersions(docId: string): DocVersion[] {
  if (docId === DEMO_VERSIONS_DOC && !demoSeeded) seedDemoVersions()
  return [...(versions[docId] ?? [])].reverse().map((version) => ({
    id: version.id,
    created_at: version.created_at,
    author: version.author,
    label: version.label,
  }))
}

export function findVersion(docId: string, versionId: string): DocVersionSnapshot | undefined {
  return versions[docId]?.find((version) => version.id === versionId)
}

export function addVersion(
  docId: string,
  user: User,
  snapshot: string,
  label?: string,
): DocVersionSnapshot {
  const history = (versions[docId] ??= [])
  const latest = history.at(-1)

  const version: DocVersionSnapshot = {
    id: `v-${nextId++}`,
    created_at: new Date().toISOString(),
    author: { id: user.id, name: user.name },
    snapshot,
    label: label ?? null,
  }

  // 같은 사람이 방금 남긴 무명 버전이면 새로 쌓지 않고 갱신한다.
  const coalescable =
    latest !== undefined &&
    !label &&
    !latest.label &&
    latest.author?.id === user.id &&
    Date.now() - new Date(latest.created_at).getTime() < COALESCE_MS

  if (coalescable) {
    history[history.length - 1] = { ...version, id: latest.id }
    return history[history.length - 1]
  }

  history.push(version)
  return version
}

export function listComments(docId: string): DocComment[] {
  return comments[docId] ?? []
}

export function addComment(
  docId: string,
  user: User,
  body: string,
  blockId: string | null,
): DocComment {
  const comment: DocComment = {
    id: `cm-${nextId++}`,
    block_id: blockId,
    author: { id: user.id, name: user.name },
    body,
    created_at: new Date().toISOString(),
    edited_at: null,
  }
  comments[docId] = [...(comments[docId] ?? []), comment]
  return comment
}

/**
 * 댓글의 글을 고친다. 쓴 사람만 고칠 수 있다. 어느 블록의 댓글인지는 바뀌지 않는다.
 * 글이 그대로면 고친 것으로 치지 않는다(「수정됨」을 붙이지 않는다). 백엔드 #296 과 같다.
 */
export function editComment(
  docId: string,
  user: User,
  commentId: string,
  body: string,
): DocComment | 'not_found' | 'forbidden' {
  const comment = comments[docId]?.find((c) => c.id === commentId)
  if (!comment) return 'not_found'
  if (comment.author.id !== user.id) return 'forbidden'
  if (comment.body !== body) {
    comment.body = body
    comment.edited_at = new Date().toISOString()
  }
  return comment
}

/**
 * 댓글을 지운다. 쓴 사람만 지울 수 있다(백엔드 #273, 임원도 남의 댓글은 못 지운다).
 * 화면은 버튼을 감출 뿐이고 여기가 판정한다.
 */
export function removeComment(
  docId: string,
  user: User,
  commentId: string,
): 'ok' | 'not_found' | 'forbidden' {
  const comment = comments[docId]?.find((c) => c.id === commentId)
  if (!comment) return 'not_found'
  if (comment.author.id !== user.id) return 'forbidden'
  comments[docId] = comments[docId].filter((c) => c !== comment)
  return 'ok'
}
