import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/lib/api'
import { useWithoutPending } from '@/lib/deferDelete'
import { queryClient } from '@/lib/queryClient'
import { meQueryKey } from '@/features/auth/queries'
import type { Schema } from '@/types'
import type { TreeItem } from './tree'
import type {
  DocComment,
  DocDetail,
  DocImport,
  DocSummary,
  DocTreeData,
  DocVersion,
  DocVersionSnapshot,
  Folder,
  UploadedFile,
} from './types'

export const docKeys = {
  tree: ['tree'] as const,
  detail: (docId: string) => ['documents', docId] as const,
  comments: (docId: string) => ['documents', docId, 'comments'] as const,
  versions: (docId: string) => ['documents', docId, 'versions'] as const,
  aiUses: (docId: string) => ['documents', docId, 'ai-uses'] as const,
  /** 버전 하나의 스냅샷. 목록 키 아래에 두면 새 버전이 저장될 때마다 같이 버려진다. */
  snapshot: (docId: string, versionId: string) =>
    ['documents', docId, 'snapshot', versionId] as const,
  trash: ['trash'] as const,
}

/** 사이드바 트리. 폴더와 문서를 한 번에 받는다. */
export function useTree() {
  return useQuery({
    queryKey: docKeys.tree,
    queryFn: () => api<DocTreeData>('/tree'),
  })
}

/**
 * 한 폴더(null 은 최상위) 바로 아래의 순서를 적힌 대로 정한다(`PUT /tree/order`, 백엔드 README 84).
 * 안 적은 것은 그대로다. 누구나 바꾸고 순서는 전 직원 공통이다.
 */
export function useReorderTree() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: Schema<'TreeOrderIn'>) =>
      api<void>('/tree/order', { method: 'PUT', body: JSON.stringify(input) }),
    // 다시 받기까지 pending 이 이어지게 약속을 돌려준다(그 전에 또 바꾸면 옛 순서로 덮는다).
    // 실패(422)해도 다시 받는다. 옛 트리로 같은 거절이 되풀이되지 않게.
    onSettled: () => qc.invalidateQueries({ queryKey: docKeys.tree }),
  })
}

export function useCreateFolder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      title: string
      parent_id?: string | null
      /** 나만 보기(개인 폴더). 최상위에만 된다. `allowed_users` 는 그래도 같이 볼 사람들. */
      private?: boolean
      allowed_users?: string[]
    }) => api<Folder>('/folders', { method: 'POST', body: JSON.stringify(input) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: docKeys.tree }),
  })
}

export function useRenameFolder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api<Folder>(`/folders/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: docKeys.tree }),
  })
}

/**
 * 폴더 열람 권한(백엔드 #421). 임원만 된다(그 외 403). 바뀐 칸만 보낸다. 사람 지정은 전체 교체다.
 * 상단 고정(`pinned`, 백엔드 README 81)도 여기로 보낸다. 역시 임원만이다.
 */
export function useSetFolderAccess() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      ...change
    }: {
      id: string
      min_role?: Folder['min_role']
      allowed_users?: string[]
      pinned?: boolean
    }) => api<Folder>(`/folders/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: docKeys.tree }),
  })
}

/**
 * 빈 폴더를 지운다(백엔드 #298). 안에 문서나 폴더가 있으면 서버가 409 `FOLDER_NOT_EMPTY` 로
 * 거절한다. 휴지통에 그 폴더의 문서가 남아 있을 때도 그렇다(트리에는 안 보인다. 문구는 서버가 준다).
 */
export function useDeleteFolder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<void>(`/folders/${id}`, { method: 'DELETE' }),
    // 실패해도 다시 받는다. 그사이 누가 문서를 넣어서 난 거절이면 트리가 낡은 것이다.
    onSettled: () => void qc.invalidateQueries({ queryKey: docKeys.tree }),
  })
}

/**
 * 문서·폴더를 다른 폴더로 옮긴다. `to` 가 null 이면 최상위인데 폴더만 된다(문서는 422).
 *
 * 서버는 문서 이동도 수정으로 친다.
 */
export function useMoveNode() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ item, to }: { item: TreeItem; to: string | null }) =>
      api<DocSummary | Folder>(item.kind === 'doc' ? `/docs/${item.id}` : `/folders/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify(item.kind === 'doc' ? { folder_id: to } : { parent_id: to }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: docKeys.tree })
      // 검색 결과는 문서가 든 폴더 이름을 같이 보여 준다.
      void qc.invalidateQueries({ queryKey: ['search'] })
    },
  })
}

/** `enabled` 는 붙일 문서가 생길 때까지 부르지 않는 자리(채팅 입력창의 카드)가 쓴다. */
export function useDoc(docId: string, enabled = true) {
  return useQuery({
    queryKey: docKeys.detail(docId),
    queryFn: () => api<DocDetail>(`/docs/${docId}`),
    enabled,
    // 서버는 잠금이 풀려도 열린 화면에 알리지 않는다(백엔드 #619). 잠긴 동안만 가끔 다시 받아 읽기 전용을 푼다.
    refetchInterval: (query) => (query.state.data?.locked ? 60_000 : false),
  })
}

/** 빈 문서의 제목. 서버가 제목을 **요구하므로**(`DocCreateIn`) 안 보내면 422 다. */
export const UNTITLED_DOC = '제목 없는 문서'

/**
 * 문서는 폴더 안에만 생긴다. 서버가 `folder_id` 와 `title` 을 둘 다 요구한다.
 *
 * `ai_source` 는 AI 가 이 문서를 근거로 써도 되는지다. 안 보내면 서버가 켠다.
 */
export function useCreateDoc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      folder_id,
      title = UNTITLED_DOC,
      ai_source,
    }: {
      folder_id: string
      title?: string
      ai_source?: boolean
    }) =>
      api<DocSummary>('/docs', {
        method: 'POST',
        body: JSON.stringify({ folder_id, title, ai_source }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

/**
 * 제목·수정시각을 서버에 투영한다. 본문과 제목의 원천은 Y.Doc이고,
 * 이 호출은 목록·검색이 볼 사본을 갱신하는 용도다.
 */
export function useTouchDoc(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    // 제목을 비우면 서버가 422 로 막는다(minLength 1). 빈 제목은 기본 문구로 보낸다.
    mutationFn: (title?: string) =>
      api<DocSummary>(`/docs/${docId}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: title === '' ? UNTITLED_DOC : title }),
      }),
    onSuccess: (doc) => {
      qc.setQueryData(docKeys.detail(docId), doc)
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

/**
 * AI 가 이 문서를 근거로 써도 되는지를 켜고 끈다. 로그인한 누구나 바꿀 수 있고 서버가 감사에 남긴다.
 * 내용 변경이 아니라서 서버가 수정 시각을 올리지 않는다.
 */
export function useSetAiSource(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ai_source: boolean) =>
      api<DocSummary>(`/docs/${docId}`, { method: 'PATCH', body: JSON.stringify({ ai_source }) }),
    onSuccess: (doc) => {
      qc.setQueryData(docKeys.detail(docId), (prev: DocDetail | undefined) =>
        prev ? { ...prev, ...doc } : undefined,
      )
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

/**
 * 문서를 잠그거나 푼다(백엔드 #619). 임원만 되고(아니면 403), 잠긴 문서는 누구도 고치지 못한다(423).
 * 트리 메뉴가 어느 문서에나 쓰도록 id 를 호출 때 받는다. 열어 둔 화면은 상세 캐시를 보고 읽기 전용이 된다.
 * 상단 고정(`pinned`, 백엔드 README 81)도 여기로 보낸다. 임원만 되고 잠긴 문서도 된다.
 */
export function useSetDocLocked() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...change }: { id: string; locked?: boolean; pinned?: boolean }) =>
      api<DocSummary>(`/docs/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    onSuccess: (doc) => {
      qc.setQueryData(docKeys.detail(doc.id), (prev: DocDetail | undefined) =>
        prev ? { ...prev, ...doc } : undefined,
      )
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

/**
 * 문서를 열지 않고 이름을 바꾼다(사이드바). 제목의 원천인 Y.Doc 을 먼저 고치고
 * (`setCollabTitle`), 그 뒤에 목록·검색이 볼 서버 사본을 맞춘다. 순서가 반대면 앞이 실패했을 때
 * 서버 사본만 새 이름이 된다.
 */
export function useRenameDoc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) => {
      // 편집기 묶음(yjs)은 문서 화면을 열 때에야 받는다. 사이드바가 그걸 앞당기지 않게 여기서 받는다.
      const { setCollabTitle } = await import('./useCollabSession')
      await setCollabTitle(id, title)
      return api<DocSummary>(`/docs/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) })
    },
    onSuccess: (doc) => qc.setQueryData(docKeys.detail(doc.id), doc),
    // 실패해도 목록은 다시 받는다. Y.Doc 까지는 바뀌고 서버 사본 맞추기만 실패한 경우, 실서버는
    // 릴레이가 닫히며 제목을 스스로 맞춘다(`yjs.py` 의 `save_room`). 트리가 옛 이름으로 남으면 안 된다.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

/**
 * 문서가 사라지거나 돌아오면 같이 흔들리는 **목록들**. 상세·댓글·버전은 건드리지 않는다.
 *
 * `['documents']` 로 한 번에 지우면 접두 일치라 모든 문서의 상세·댓글·버전까지 딸려 간다.
 * 바로 위에서 상세를 "다시 부르지 않는다" 고 해 둔 것도 그 한 줄이 도로 무효로 만든다.
 */
function invalidateDocLists(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: docKeys.tree })
  // 휴지통은 살아 있는 목록의 여집합이다. 한쪽이 바뀌면 다른 쪽도 바뀐다.
  void qc.invalidateQueries({ queryKey: docKeys.trash })
  void qc.invalidateQueries({ queryKey: ['search'] })
}

/** 휴지통으로 보낸다. 30일 뒤 서버가 영구 삭제한다. 그 전에는 휴지통 화면에서 되돌릴 수 있다. */
export function useTrashDoc(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api<void>(`/docs/${docId}`, { method: 'DELETE' }),
    onSuccess: () => {
      /*
       * 상세 캐시에 휴지통 표시를 직접 찍는다. 다시 부르게 두면 아직 이 화면이 그 쿼리를 보고
       * 있어서 요청이 한 번 더 나가고, 아무것도 안 하면 `staleTime` 동안 살아 있는 문서로
       * 남아 같은 주소를 다시 열었을 때 편집기가 뜬다.
       *
       * 시각은 서버 값이 아니다(DELETE 는 204 라 본문이 없다). 다음 조회에서 서버 값으로
       * 덮인다. 영구 삭제 예정일 계산에만 쓰이므로 이 정도 오차는 화면에 안 보인다.
       */
      qc.setQueryData(docKeys.detail(docId), (prev: DocDetail | undefined) =>
        prev ? { ...prev, deleted_at: new Date().toISOString() } : undefined,
      )
      void qc.invalidateQueries({ queryKey: docKeys.detail(docId), refetchType: 'none' })
      invalidateDocLists(qc)
    },
  })
}

/**
 * 휴지통에서 되돌린다. 훅이 아니라 그냥 함수다.
 *
 * 되돌리기를 누르는 자리가 **문서를 떠난 뒤의 토스트**이기 때문이다. 훅으로 만들면 그 요청을
 * 건 화면이 이미 없어서 `mutate` 에 넘긴 성공·실패 콜백이 불리지 않는다(관찰자에 리스너가
 * 없다). 캐시는 갱신되는데 사용자에게는 아무 표시가 없고, 실패해도 조용하다.
 */
export async function untrashDoc(docId: string): Promise<DocSummary> {
  const doc = await api<DocSummary>(`/docs/${docId}/untrash`, { method: 'POST' }).catch(
    (err: unknown) => {
      /*
       * 훅 밖이라 `lib/queryClient.ts` 의 401 처리가 안 탄다. 그 처리는 쿼리·뮤테이션 캐시의
       * 오류 훅에 걸려 있는데 이 호출은 둘 다 아니다. 그대로 두면 되돌리기를 누르는 사이에
       * 세션이 끊겼을 때 "되돌리지 못했습니다" 만 뜨고 로그인 화면으로 못 간다.
       */
      if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(meQueryKey, null)
      throw err
    },
  )
  queryClient.setQueryData(docKeys.detail(doc.id), (prev: DocDetail | undefined) =>
    prev ? { ...prev, ...doc } : undefined,
  )
  void queryClient.invalidateQueries({ queryKey: docKeys.detail(doc.id), refetchType: 'none' })
  invalidateDocLists(queryClient)
  return doc
}

export function useVersions(docId: string) {
  return useQuery({
    queryKey: docKeys.versions(docId),
    queryFn: () => api<{ items: DocVersion[] }>(`/docs/${docId}/versions`),
  })
}

/**
 * 그 버전의 스냅샷을 받는다. 목록에는 없다(`DocVersion` 주석).
 *
 * 이름이 `restore` 지만 서버는 아무것도 되돌리지 않는다. 서버가 Y.Doc 을 과거 상태로
 * 갈아끼우면 접속 중인 다른 사람과 병합돼 도로 취소된다. 되돌리기는 클라이언트가
 * '앞으로 가는 편집' 한 번으로 한다(`DocWorkspace` 의 `restore`).
 */
export function useVersionSnapshot(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    // 캐시를 거친다. 스냅샷은 그 시점의 표식이라 바뀌지 않으므로, 버전을 오가며 미리보기를
    // 열 때마다 같은 것을 다시 받을 이유가 없다. 같이 눌린 요청도 하나로 합쳐진다.
    mutationFn: (versionId: string) =>
      qc.fetchQuery({
        queryKey: docKeys.snapshot(docId, versionId),
        queryFn: () =>
          api<DocVersionSnapshot>(`/docs/${docId}/restore`, {
            method: 'POST',
            body: JSON.stringify({ version_id: versionId }),
          }),
        staleTime: Infinity,
      }),
  })
}

export function useSaveVersion(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { snapshot: string; label?: string }) =>
      api<DocVersionSnapshot>(`/docs/${docId}/versions`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: (saved) => {
      // 서버는 같은 사람의 이어진 저장을 같은 버전 id 에 덮어쓴다. 그 id 의 스냅샷을 받아 둔 것이
      // 있으면 옛 내용이므로 버린다. 안 그러면 미리보기와 앞 버전 비교가 옛 내용을 쓴다.
      qc.removeQueries({ queryKey: docKeys.snapshot(docId, saved.id) })
      // 응답에 스냅샷이 실려 오지만 목록 캐시에 넣지 않는다. `DocVersionSnapshot` 은
      // `DocVersion` 의 하위 타입이라 `setQueryData` 가 타입 검사를 통과하면서 목록에 스냅샷을
      // 도로 섞어 넣는다. 이 커밋이 없애려던 상태가 캐시 안에서 되살아난다.
      void qc.invalidateQueries({ queryKey: docKeys.versions(docId) })
    },
  })
}

/**
 * 파일을 올리고 접근 URL을 받는다. 캐시할 것이 없어 react-query를 거치지 않는다.
 * 본문(Y.Doc)에는 바이너리가 아니라 여기서 받은 url만 들어간다.
 *
 * `doc_id` 는 어느 문서에서 올렸는지다. 자료실이 출처로 쓴다. 없는 문서나 휴지통에 든 문서면
 * 서버가 422 로 거절한다.
 */
export function uploadFile(file: File, docId: string) {
  const form = new FormData()
  form.append('file', file)
  form.append('doc_id', docId)
  return api<UploadedFile>('/files', { method: 'POST', body: form })
}

/**
 * docx·xlsx·hwpx·hwp·pdf 를 새 문서로 가져온다. 변환에 몇 초 걸린다. 본문은 서버가 심어 두므로(README 61)
 * 돌아온 문서를 열기만 하면 된다. 목록은 다시 받는다.
 */
/** 가져오기 뮤테이션 키. 트리가 두 벌(AppLayout)이라 가져오는 중인지를 캐시에서 같이 본다. */
export const IMPORT_MUTATION_KEY = ['docs', 'import'] as const

export function useImportDoc() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: IMPORT_MUTATION_KEY,
    // `index`·`total` 은 서버로 안 간다. 여러 파일일 때 진행 표시가 캐시에서 읽는다.
    mutationFn: ({
      file,
      folderId,
    }: {
      file: File
      folderId: string
      index?: number
      total?: number
    }) => {
      const form = new FormData()
      form.append('file', file)
      form.append('folder_id', folderId)
      return api<DocImport>('/docs/import', { method: 'POST', body: form })
    },
    // 실패해도 다시 받는다. 응답만 잃었으면(긴 변환 중 끊김) 서버에는 문서가 이미 생겼다.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['documents'] })
      void qc.invalidateQueries({ queryKey: docKeys.tree })
    },
  })
}

export function useComments(docId: string) {
  return useQuery({
    queryKey: docKeys.comments(docId),
    queryFn: () => api<{ items: DocComment[] }>(`/docs/${docId}/comments`),
  })
}

/** 이 문서에서 AI 를 쓴 기록(백엔드 README 82). 남의 것은 `question`·`result` 가 `null` 로 온다. */
export function useAiUses(docId: string) {
  return useQuery({
    queryKey: docKeys.aiUses(docId),
    queryFn: () => api<Schema<'DocUsesOut'>>(`/docs/${docId}/ai-uses`),
  })
}

export function useAddComment(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    // `block_id` 가 없으면 문서 전체에 다는 댓글이다.
    mutationFn: (input: { body: string; block_id?: string }) =>
      api<DocComment>(`/docs/${docId}/comments`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: docKeys.comments(docId) })
    },
  })
}

/**
 * 내 댓글의 글을 고친다. 응답을 캐시에 꽂지 않고 목록을 다시 받는다(지우기와 같은 규약).
 * 실패해도 다시 받는다. 다른 탭에서 지운 댓글(404)이면 이 목록이 옛것이다.
 */
export function useEditComment(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: string }) =>
      api<DocComment>(`/docs/${docId}/comments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body }),
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: docKeys.comments(docId) }),
  })
}

export function useDeleteComment(docId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (commentId: string) =>
      api<void>(`/docs/${docId}/comments/${commentId}`, { method: 'DELETE' }),
    // 실패해도 다시 받는다. 다른 탭에서 이미 지운 댓글(404)이면 이 목록이 옛것이다.
    // 다시 받기를 기다린다. 안 기다리면 줄이 사라지기 전에 버튼이 되살아나 한 번 더 눌린다.
    onSettled: () => qc.invalidateQueries({ queryKey: docKeys.comments(docId) }),
  })
}

/** 휴지통 목록. 지운 지 최근 순으로 서버가 정렬해 준다. */
export function useTrash() {
  // 영구 삭제·비우기는 되돌리기 시간 동안 늦게 보낸다. 그동안 그 줄은 빼고 그린다.
  const select = useWithoutPending<DocSummary>()
  return useQuery({
    queryKey: docKeys.trash,
    queryFn: () => api<{ items: DocSummary[] }>('/trash'),
    select,
  })
}

/**
 * 휴지통에서 되돌리기. 위의 `untrashDoc` 을 훅으로 감싼 것이다.
 *
 * 토스트에서 부르는 쪽은 화면이 이미 사라진 뒤라 훅을 쓸 수 없었다. 휴지통 화면은 요청을 건
 * 자리가 그대로 있으므로, 줄마다 진행 상태를 보이려고 훅으로 쓴다. 캐시 갱신은 함수가 한다.
 */
export function useUntrashDoc() {
  return useMutation({ mutationFn: untrashDoc })
}

/**
 * 영구 삭제(`?hard=1`). 임원만 할 수 있고 버전·댓글·색인까지 같이 지운다. 되돌릴 수 없다.
 *
 * 30일을 기다리지 않고 지금 지우는 길이다. 등급이 모자라면 서버가 403 을 주고 감사 기록에
 * 거부가 남는다.
 */
export function usePurgeDoc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (docId: string) => api<void>(`/docs/${docId}?hard=1`, { method: 'DELETE' }),
    onSuccess: (_data, docId) => qc.removeQueries({ queryKey: docKeys.detail(docId) }),
    // 실패해도 목록은 다시 받는다. 그사이 누가 되돌렸거나(409) 이미 지운(404) 문서의 줄이 남아
    // 있으면 다시 눌러도 같은 답만 온다.
    onSettled: () => invalidateDocLists(qc),
  })
}

/**
 * 휴지통 비우기. 넘겨받은 문서를 하나씩 영구 삭제한다(위와 같은 `?hard=1`, 임원만).
 *
 * 한 번에 지우는 서버 경로는 없다. 있는 경로를 차례로 부른다. 중간에 하나가 실패해도 멈추지
 * 않고 끝까지 간 뒤 몇 개가 남았는지 돌려준다. 멈추면 앞의 것만 지워진 채로 이유도 모른다.
 *
 * 확인 창을 열어 둔 사이 누가 되돌린 문서는 서버가 막는다(409 `NOT_TRASHED`, 백엔드 #294. 문서
 * 행을 잠그고 판정해 되돌리기와 겹쳐도 틈이 없다). 그 문서와 이미 지워진 문서(404)는 실패가
 * 아니라 건드리지 않은 문서로 센다.
 *
 * ponytail: 차례로 보내서 문서가 많으면 그만큼 오래 걸린다. 휴지통은 30일이면 서버가 스스로
 * 비우고 목록도 한 쪽(서버 기본 개수)뿐이라 지금은 충분하다. 느려지면 서버에 한 번에 지우는
 * 경로를 청한다.
 */
export function useEmptyTrash() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (docIds: string[]) => {
      let failed = 0
      let skipped = 0
      /** 지우지 않은 문서. 늦게 지우기(`deferDelete`)가 이것만 목록에 다시 보이게 한다. */
      const kept: string[] = []
      for (const docId of docIds) {
        try {
          await api<void>(`/docs/${docId}?hard=1`, { method: 'DELETE' })
          qc.removeQueries({ queryKey: docKeys.detail(docId) })
        } catch (err) {
          const status = err instanceof ApiError ? err.status : 0
          // 권한이 없거나(403) 로그인이 풀렸으면(401) 나머지도 같은 답이다. 문서마다 거부 기록을
          // 남기지 않게 멈춘다.
          if (status === 403 || status === 401) throw err
          if (status === 409 || status === 404) skipped += 1
          else failed += 1
          kept.push(docId)
        }
      }
      return {
        removed: docIds.length - failed - skipped,
        failed,
        /** 그사이 누가 되돌렸거나 이미 지워져 건드리지 않은 문서 수. */
        skipped,
        kept,
      }
    },
    // 일부만 지워졌어도, 중간에 던졌어도 목록은 다시 받는다.
    onSettled: () => invalidateDocLists(qc),
  })
}
