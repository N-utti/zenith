import { expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { dropOnRetry, rejected, reusableFiles, topFolders } from './scope'

it('topFolders 는 부모가 없는 폴더만 남긴다. 트리가 아직 없으면 빈 목록', () => {
  const folder = (id: string, parent_id: string | null) => ({
    id,
    parent_id,
    title: id,
    sort: 0,
    min_role: 'member' as const,
    allowed_users: [],
    owner_id: null,
    pinned_at: null,
  })
  const tree = { folders: [folder('a', null), folder('b', 'a'), folder('c', null)], docs: [] }
  expect(topFolders(tree).map((f) => f.id)).toEqual(['a', 'c'])
  expect(topFolders(undefined)).toEqual([])
})

it('rejected 는 사유가 문자열인 422 만 폴더 거절로 본다', () => {
  const body = { detail: '없는 폴더입니다.', code: 'VALIDATION' }
  expect(rejected(new ApiError(422, '없는 폴더입니다.', body))).toBe(true)
  // 스키마 검증 실패는 사유가 배열이다. 폴더와 무관하니 범위를 버리면 안 된다.
  const schema = { detail: [{ loc: ['body', 'message'], msg: 'too long' }], code: 'VALIDATION' }
  expect(rejected(new ApiError(422, '', schema))).toBe(false)
  expect(rejected(new ApiError(429, '요청이 많습니다.'))).toBe(false)
  expect(rejected(new Error('연결 실패'))).toBe(false)
})

it('dropOnRetry 는 폴더와 참고 문서 중 거절된 쪽만 뺀다', () => {
  const no = (detail: string) => new ApiError(422, detail, { detail, code: 'VALIDATION' })
  const folder = no('없는 폴더입니다.')
  const doc = no('없는 문서입니다.')
  // 폴더만, 참고 문서만 보냈으면 그쪽을 뺀다.
  expect(dropOnRetry('f-1', [], doc)).toBe('scope')
  expect(dropOnRetry(null, ['d-1'], doc)).toBe('docs')
  // 둘 다 보냈으면 문구로 가른다. 폴더가 멀쩡한데 범위를 풀면 안 된다.
  expect(dropOnRetry('f-1', ['d-1'], folder)).toBe('scope')
  expect(dropOnRetry('f-1', ['d-1'], doc)).toBe('docs')
  expect(dropOnRetry('f-1', ['d-1'], no('참고 문서는 5개까지입니다.'))).toBe('docs')
  // 거절이 아니면(스키마 검증, 연결 실패) 아무것도 빼지 않는다.
  const schema = { detail: [{ loc: ['body', 'message'], msg: 'too long' }], code: 'VALIDATION' }
  expect(dropOnRetry('f-1', ['d-1'], new ApiError(422, '', schema))).toBeNull()
  expect(dropOnRetry('f-1', ['d-1'], new Error('연결 실패'))).toBeNull()
})

it('dropOnRetry 는 첨부 거절이면 첨부만 뺀다. 참고 문서·폴더는 그대로', () => {
  const no = (detail: string) => new ApiError(422, detail, { detail, code: 'VALIDATION' })
  expect(dropOnRetry('f-1', ['d-1'], no('없는 첨부입니다.'), ['a-1'])).toBe('attachments')
  expect(dropOnRetry(null, ['d-1'], no('첨부는 3개까지입니다.'), ['a-1'])).toBe('attachments')
  // 첨부를 안 보냈으면 그 문구는 첨부 탓일 수 없다. 기존 규칙대로.
  expect(dropOnRetry(null, ['d-1'], no('없는 첨부입니다.'))).toBe('docs')
  // 문서 거절은 첨부가 있어도 문서를 뺀다.
  expect(dropOnRetry(null, ['d-1'], no('없는 문서입니다.'), ['a-1'])).toBe('docs')
  // 첨부만 보냈는데 문구가 바뀌었으면 첨부 탓이다. 같은 422 를 되풀이하지 않는다.
  expect(dropOnRetry(null, [], no('다른 문구'), ['a-1'])).toBe('attachments')
})

it('reusableFiles 는 마지막 내 질문의 첨부만, 7일 안의 것만 되살린다', () => {
  const now = Date.parse('2026-12-10T00:00:00Z')
  const file = { id: 'a-1', name: '영수증.png' }
  const ask = (createdAt: string, attachments?: (typeof file)[]) => ({
    id: createdAt,
    role: 'user' as const,
    body: '질문',
    createdAt,
    attachments,
  })
  const answer = { id: 'x', role: 'assistant' as const, body: '답', createdAt: '2026-12-09T00:00:01Z' }
  expect(reusableFiles([ask('2026-12-09T00:00:00Z', [file]), answer], now)).toEqual([file])
  // 마지막 질문에서 첨부를 뺐으면 그 앞 질문의 것을 되살리지 않는다.
  expect(
    reusableFiles([ask('2026-12-08T00:00:00Z', [file]), ask('2026-12-09T00:00:00Z')], now),
  ).toEqual([])
  // 7일이 지났으면 서버에 원본이 없다.
  expect(reusableFiles([ask('2026-12-02T23:59:59Z', [file])], now)).toEqual([])
  expect(reusableFiles([], now)).toEqual([])
})
