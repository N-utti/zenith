import { expect, it } from 'vitest'
import {
  ancestorsOf,
  buildTree,
  canDrop,
  findFolder,
  folderAccessChange,
  folderAccessLabel,
  privateRootOf,
  folderRows,
  folderSummary,
  foldersTo,
  dropSlot,
  previewDocs,
  reorderIds,
  siblingsOf,
  splitPinned,
  type TreeNode,
} from './tree'
import type { DocSummary, DocTreeData, Folder } from './types'

const folder = (id: string, parent_id: string | null, title: string, sort = 0): Folder => ({
  id,
  parent_id,
  title,
  sort,
  min_role: 'member',
  allowed_users: [],
  owner_id: null,
  pinned_at: null,
})
const doc = (
  id: string,
  folder_id: string,
  title: string,
  deleted_at: string | null = null,
): DocSummary => ({
  id,
  folder_id,
  title,
  updated_at: '2026-09-17T00:00:00Z',
  updated_by: null,
  deleted_at,
  ai_source: true,
  locked: false,
  pinned_at: null,
  sort: 0,
})

const data: DocTreeData = {
  folders: [
    folder('f-1', null, '회사 위키', 1),
    folder('f-0', null, '팀', 0),
    folder('f-2', 'f-1', '제품'),
  ],
  docs: [
    doc('d-1', 'f-2', '로드맵'),
    doc('d-2', 'f-1', '규정'),
    doc('d-3', 'f-1', '지운 것', '2026-09-16T00:00:00Z'),
  ],
}

it('폴더가 폴더를 담고 문서는 폴더에만 담긴다. 폴더가 문서보다 위', () => {
  const tree = buildTree(data)
  // 최상위는 sort 순: 팀(0) → 회사 위키(1)
  expect(tree.map((n) => (n.kind === 'folder' ? n.folder.title : n.doc.title))).toEqual([
    '팀',
    '회사 위키',
  ])

  const wiki = tree[1]
  expect(wiki.kind).toBe('folder')
  if (wiki.kind !== 'folder') return
  // 폴더가 먼저, 그다음 문서. 휴지통에 든 문서는 빠진다.
  expect(wiki.children.map((n) => (n.kind === 'folder' ? n.folder.title : n.doc.title))).toEqual([
    '제품',
    '규정',
  ])
})

it('findFolder: 깊이에 상관없이 그 폴더 노드. folderSummary: 바로 아래 것만 센다', () => {
  const tree = buildTree({
    folders: [...data.folders, folder('f-4', 'f-2', '손자')],
    docs: data.docs,
  })
  const wiki = findFolder(tree, 'f-1')
  expect(wiki?.children.map((n) => (n.kind === 'folder' ? n.folder.title : n.doc.title))).toEqual([
    '제품',
    '규정',
  ])
  // 휴지통 문서(d-3)는 트리에 없어 수에도 안 든다.
  expect(folderSummary(wiki!)).toBe('폴더 1개 · 문서 1개')
  expect(folderSummary(findFolder(tree, 'f-2')!)).toBe('폴더 1개 · 문서 1개')
  expect(folderSummary(findFolder(tree, 'f-4')!)).toBe('비어 있음')
  expect(findFolder(tree, 'f-없음')).toBeUndefined()
})

it('부모를 잃은 것은 최상위로 올린다. 트리에서 사라지면 열 방법이 없다', () => {
  const orphan: DocTreeData = {
    folders: [folder('f-9', 'f-없음', '떠도는 폴더')],
    docs: [doc('d-9', 'f-없음', '떠도는 문서')],
  }
  expect(buildTree(orphan)).toHaveLength(2)
})

it('문서까지의 폴더 사슬과 펼칠 폴더 id', () => {
  expect(foldersTo('d-1', data).map((f) => f.title)).toEqual(['회사 위키', '제품'])
  expect(ancestorsOf('d-1', data)).toEqual(['f-1', 'f-2'])
  expect(ancestorsOf(undefined, data)).toEqual([])
  // 없는 문서로 물어도 죽지 않는다.
  expect(foldersTo('d-없음', data)).toEqual([])
})

it('순환 참조가 생겨도 멈추고, 그 가지가 화면에서 사라지지 않는다', () => {
  const loop: DocTreeData = {
    folders: [folder('a', 'b', 'A'), folder('b', 'a', 'B'), folder('self', 'self', '자기참조')],
    docs: [doc('d', 'a', '문서')],
  }
  expect(foldersTo('d', loop).length).toBeLessThanOrEqual(3)

  // 서로를 부모로 삼으면 둘 다 "부모가 있으니" 최상위에 못 들어간다. 그대로 두면 안의 문서까지
  // 열 방법이 없어진다. 최상위에서 닿지 않는 폴더는 끌어올린다.
  const tree = buildTree(loop)
  const titles = tree.map((n) => (n.kind === 'folder' ? n.folder.title : n.doc.title))
  expect(titles).toContain('자기참조')
  expect(titles.length).toBeGreaterThan(0)
  // 고리가 끊겨 있어야 한다. 남아 있으면 자식을 따라 그리다 무한 재귀에 빠진다.
  expect(titles).toEqual(expect.arrayContaining(['A', 'B', '자기참조']))
  const a = tree.find((n) => n.kind === 'folder' && n.folder.title === 'A')
  expect(a?.kind === 'folder' && a.children.some((c) => c.kind === 'doc')).toBe(true)
})

it('folderRows: 폴더만 트리 순서대로 펴고 깊이를 단다', () => {
  // 자식 폴더는 부모 바로 뒤에, 한 단 깊게. 문서는 빠진다.
  expect(folderRows(buildTree(data)).map((r) => [r.folder.id, r.depth])).toEqual([
    ['f-0', 0],
    ['f-1', 0],
    ['f-2', 1],
  ])
  expect(folderRows(buildTree({ folders: [], docs: [] }))).toEqual([])
})

it('canDrop: 이미 있는 자리, 자기 자신과 자기 아래, 문서의 최상위는 놓을 자리가 아니다', () => {
  const d1 = { kind: 'doc', id: 'd-1' } as const
  expect(canDrop(d1, 'f-0', data, 'u-9')).toBe(true)
  expect(canDrop(d1, 'f-2', data, 'u-9')).toBe(false) // 이미 그 폴더
  expect(canDrop(d1, null, data, 'u-9')).toBe(false) // 문서는 폴더 안에만
  expect(canDrop({ kind: 'doc', id: 'd-없음' }, 'f-0', data, 'u-9')).toBe(false)

  const wiki = { kind: 'folder', id: 'f-1' } as const
  expect(canDrop(wiki, 'f-0', data, 'u-9')).toBe(true)
  expect(canDrop(wiki, 'f-1', data, 'u-9')).toBe(false) // 자기 자신
  expect(canDrop(wiki, 'f-2', data, 'u-9')).toBe(false) // 자기 아래
  expect(canDrop(wiki, null, data, 'u-9')).toBe(false) // 이미 최상위
  expect(canDrop({ kind: 'folder', id: 'f-2' }, null, data, 'u-9')).toBe(true)
  expect(canDrop({ kind: 'folder', id: 'f-2' }, 'f-1', data, 'u-9')).toBe(false) // 이미 그 부모

  // 이미 고리가 있는 데이터에서도 멈춘다. 끄는 내내 불리므로 안 멈추면 탭이 멎는다.
  const loop: DocTreeData = { folders: [folder('a', 'b', 'A'), folder('b', 'a', 'B')], docs: [] }
  expect(
    canDrop(
      { kind: 'folder', id: 'f-0' },
      'a',
      {
        ...loop,
        folders: [...loop.folders, folder('f-0', null, '팀')],
      },
      'u-9',
    ),
  ).toBe(true)
})

it('previewDocs: 넘치면 최근 수정순으로 자르고, 열린 문서는 남긴다', () => {
  const at = (id: string, day: number): DocSummary => ({
    ...doc(id, 'f-1', id),
    updated_at: `2026-09-${String(day).padStart(2, '0')}T00:00:00Z`,
  })
  const docs = [at('a', 1), at('b', 5), at('c', 3), at('d', 4)]

  // 다 보이면 트리 순서(이름순) 그대로다.
  expect(previewDocs(docs, 5).map((d) => d.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(previewDocs(docs, 2).map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 2, 'a').map((d) => d.id)).toEqual(['b', 'd', 'a'])
  // 이미 보이는 문서, 다른 폴더의 문서는 덧붙이지 않는다.
  expect(previewDocs(docs, 2, 'b').map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 2, 'zz').map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 4).map((d) => d.id)).toEqual(['a', 'b', 'c', 'd'])

  // 누가 순서를 정한 폴더(하나라도 sort > 0)면 넘쳐도 최근순이 아니라 트리 순서의 앞 N 개다.
  const sorted = [{ ...docs[0], sort: 2 }, docs[1], { ...docs[2], sort: 1 }, docs[3]]
  expect(previewDocs(sorted, 2).map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(sorted, 3, 'a').map((d) => d.id)).toEqual(['b', 'd', 'c', 'a'])
})

it('문서도 폴더처럼 sort 순, 같으면 이름순이다(0 은 손대지 않은 것이라 맨 위)', () => {
  const tree = buildTree({
    folders: [folder('f', null, '폴더')],
    docs: [
      { ...doc('a', 'f', '가'), sort: 2 },
      { ...doc('b', 'f', '나'), sort: 1 },
      doc('c', 'f', '하'),
      doc('d', 'f', '다'),
    ],
  })
  const f = findFolder(tree, 'f')!
  expect(f.children.map((n) => (n.kind === 'doc' ? n.doc.id : n.folder.id))).toEqual([
    'd',
    'c',
    'b',
    'a',
  ])
})

it('folderAccessLabel: 직접 건 제한만 설명하고, 전원 열람이면 없다', () => {
  const f = folder('a', null, '인사')
  expect(folderAccessLabel(f)).toBeNull()
  expect(folderAccessLabel({ ...f, min_role: 'exec' })).toBe('열람: 임원')
  expect(folderAccessLabel({ ...f, min_role: 'lead', allowed_users: ['u1', 'u2'] })).toBe(
    '열람: 팀장 이상 + 지정한 2명',
  )
  // 전원 열람에 사람만 지정해도 서버는 제한 폴더로 본다(이동은 임원만).
  expect(folderAccessLabel({ ...f, allowed_users: ['u1'] })).toBe('열람: 전원 + 지정한 1명')
})

it('folderAccessChange: 바뀐 칸만, 전원이면 사람 지정을 비운다', () => {
  const f = { ...folder('a', null, '인사'), min_role: 'exec' as const, allowed_users: ['u2', 'u1'] }
  expect(folderAccessChange(f, 'exec', ['u1', 'u2'])).toBeNull() // 순서만 다름
  expect(folderAccessChange(f, 'lead', ['u1', 'u2'])).toEqual({ min_role: 'lead' })
  expect(folderAccessChange(f, 'exec', ['u1'])).toEqual({ allowed_users: ['u1'] })
  expect(folderAccessChange(f, 'member', ['u1', 'u2'])).toEqual({
    min_role: 'member',
    allowed_users: [],
  })
})

it('개인 폴더: 주인과 고른 사람으로 설명하고, 볼 사람만 바꾼다', () => {
  const mine = { ...folder('p', null, '내 것'), owner_id: 'u-me' }
  expect(folderAccessLabel(mine)).toBe('열람: 주인만')
  expect(folderAccessLabel({ ...mine, allowed_users: ['u1', 'u2'] })).toBe(
    '열람: 주인 + 지정한 2명',
  )
  // 등급 폴더와 달리 「전원」이어도 고른 사람을 비우지 않는다. 개인 폴더는 등급이 늘 전원이다.
  expect(folderAccessChange(mine, 'member', ['u2', 'u1'])).toEqual({ allowed_users: ['u1', 'u2'] })
  expect(folderAccessChange({ ...mine, allowed_users: ['u1'] }, 'member', ['u1'])).toBeNull()
  expect(folderAccessChange({ ...mine, allowed_users: ['u1'] }, 'member', [])).toEqual({
    allowed_users: [],
  })
})

it('privateRootOf: 개인 폴더와 그 아래에서만 그 최상위를 준다', () => {
  const mine = { ...folder('p', null, '내 것'), owner_id: 'u-me' }
  const folders = [
    mine,
    folder('p1', 'p', '하위'),
    folder('p2', 'p1', '더 아래'),
    folder('a', null, '공용'),
  ]
  expect(privateRootOf(folders, 'p')).toBe(mine)
  expect(privateRootOf(folders, 'p2')).toBe(mine)
  expect(privateRootOf(folders, 'a')).toBeNull()
  expect(privateRootOf(folders, 'none')).toBeNull()
})

it('개인 폴더 경계: 폴더는 못 넘고, 문서는 걸린 개인 폴더들의 주인만 넘긴다', () => {
  const mine = { ...folder('p-1', null, '내 메모'), owner_id: 'u-9' }
  const shared = { ...folder('q-1', null, '남의 폴더'), owner_id: 'u-2', allowed_users: ['u-9'] }
  const priv: DocTreeData = {
    folders: [
      mine,
      folder('p-2', 'p-1', '아이디어'),
      shared,
      folder('q-2', 'q-1', '자료'),
      folder('s-1', null, '공용'),
      folder('s-2', 's-1', '회의록'),
    ],
    docs: [doc('d-p', 'p-2', '초안'), doc('d-q', 'q-2', '받은 것'), doc('d-s', 's-2', '회의')],
  }
  const me = 'u-9'
  // 폴더: 개인 폴더 자체는 어디로도, 공용은 개인 안으로, 개인 안은 밖이나 다른 개인 폴더로 못 간다.
  expect(canDrop({ kind: 'folder', id: 'p-1' }, 's-1', priv, me)).toBe(false)
  expect(canDrop({ kind: 'folder', id: 's-2' }, 'p-1', priv, me)).toBe(false)
  expect(canDrop({ kind: 'folder', id: 'p-2' }, null, priv, me)).toBe(false)
  // 개인 폴더끼리는 양쪽 다 내 것일 때만. 받은 폴더(q-1)는 남의 것이라 안 된다.
  expect(canDrop({ kind: 'folder', id: 'p-2' }, 'q-1', priv, me)).toBe(false)
  const two = {
    ...priv,
    folders: [...priv.folders, { ...folder('p-9', null, '둘째'), owner_id: me }],
  }
  expect(canDrop({ kind: 'folder', id: 'p-2' }, 'p-9', two, me)).toBe(true)
  expect(canDrop({ kind: 'folder', id: 's-2' }, null, priv, me)).toBe(true)

  // 문서: 내 개인 폴더 안팎은 된다.
  expect(canDrop({ kind: 'doc', id: 'd-s' }, 'p-1', priv, me)).toBe(true)
  expect(canDrop({ kind: 'doc', id: 'd-p' }, 's-1', priv, me)).toBe(true)
  // 볼 사람으로 받은 폴더는 그 안에서만 옮긴다. 꺼내거나 넣거나 내 폴더로 가져가지 못한다.
  expect(canDrop({ kind: 'doc', id: 'd-q' }, 'q-1', priv, me)).toBe(true)
  expect(canDrop({ kind: 'doc', id: 'd-q' }, 's-1', priv, me)).toBe(false)
  expect(canDrop({ kind: 'doc', id: 'd-q' }, 'p-1', priv, me)).toBe(false)
  expect(canDrop({ kind: 'doc', id: 'd-s' }, 'q-2', priv, me)).toBe(false)
})

const idOf = (n: TreeNode) => (n.kind === 'doc' ? n.doc.id : n.folder.id)

it('splitPinned: 고정한 것은 깊어도 본 목록에서 빠지고 묶음에 고정한 순으로 나온다', () => {
  const at = (iso: string) => ({ pinned_at: iso })
  const tree = buildTree({
    folders: [
      folder('f-1', null, '위키'),
      { ...folder('f-2', 'f-1', '깊은 폴더'), ...at('2026-12-02T00:00:00Z') },
      folder('f-3', 'f-2', '그 아래'),
      folder('f-4', null, '팀'),
    ],
    docs: [
      { ...doc('d-1', 'f-1', '규칙'), ...at('2026-12-03T00:00:00Z') },
      // 고정 폴더 안의 고정 문서는 하위에서 빠지고 묶음에 따로 나온다.
      { ...doc('d-2', 'f-3', '안내'), ...at('2026-12-01T00:00:00+09:00') },
      doc('d-3', 'f-3', '보통'),
      // 휴지통 문서는 고정돼 있어도 트리에 없다.
      { ...doc('d-4', 'f-1', '지운 것', '2026-12-04T00:00:00Z'), ...at('2026-11-01T00:00:00Z') },
    ],
  })
  const view = splitPinned(tree)
  expect(view.pinned.map(idOf)).toEqual(['d-2', 'f-2', 'd-1'])
  // 본 목록: 위키 안에 고정한 폴더·문서가 없다. 팀은 그대로.
  expect(view.main.map(idOf)).toEqual(['f-1', 'f-4'])
  expect(findFolder(view.main, 'f-1')!.children).toEqual([])
  // 고정 폴더는 하위 트리를 데리고 간다. 그 안의 고정 문서만 빠진다.
  expect(findFolder(view.pinned, 'f-3')!.children.map(idOf)).toEqual(['d-3'])
  // 전체 트리(다른 화면이 쓰는 것)는 그대로다.
  expect(findFolder(tree, 'f-3')!.children.map(idOf)).toEqual(['d-3', 'd-2'])
  expect(splitPinned([])).toEqual({ pinned: [], main: [] })
})

it('siblingsOf·reorderIds: 사이드바에 보이는 같은 부모·같은 종류 안에서만 옮긴다', () => {
  const view = splitPinned(
    buildTree({
      folders: [
        folder('f-1', null, '가', 1),
        folder('f-2', null, '나', 2),
        { ...folder('f-3', null, '다', 3), pinned_at: '2026-12-01T00:00:00Z' },
        folder('f-4', 'f-3', '하위 1'),
        folder('f-5', 'f-3', '하위 2'),
      ],
      docs: [
        doc('d-1', 'f-1', '갑'),
        doc('d-2', 'f-1', '을'),
        { ...doc('d-3', 'f-1', '병'), pinned_at: '2026-12-02T00:00:00Z' },
        doc('d-4', 'f-2', '정'),
      ],
    }),
  )
  // 최상위 폴더: 고정된 f-3 은 빠진다.
  expect(siblingsOf(view, { kind: 'folder', id: 'f-2' }, 5, 'u-me')).toEqual({
    parentId: null,
    ids: ['f-1', 'f-2'],
    shown: ['f-1', 'f-2'],
  })
  // 고정 폴더 안의 형제는 평소처럼.
  expect(siblingsOf(view, { kind: 'folder', id: 'f-5' }, 5, 'u-me')).toEqual({
    parentId: 'f-3',
    ids: ['f-4', 'f-5'],
    shown: ['f-4', 'f-5'],
  })
  // 문서: 고정된 d-3 은 안 적는다.
  expect(siblingsOf(view, { kind: 'doc', id: 'd-2' }, 5, 'u-me')).toEqual({
    parentId: 'f-1',
    ids: ['d-1', 'd-2'],
    shown: ['d-1', 'd-2'],
  })
  // 고정 묶음 맨 위 줄끼리는 순서를 바꾸지 않는다.
  expect(siblingsOf(view, { kind: 'folder', id: 'f-3' }, 5, 'u-me')).toBeNull()
  expect(siblingsOf(view, { kind: 'doc', id: 'd-3' }, 5, 'u-me')).toBeNull()

  const ids = ['a', 'b', 'c', 'd']
  expect(reorderIds(ids, 'd', 'b', false)).toEqual(['a', 'd', 'b', 'c'])
  expect(reorderIds(ids, 'a', 'c', true)).toEqual(['b', 'c', 'a', 'd'])
  expect(reorderIds(ids, 'a', 'd', true)).toEqual(['b', 'c', 'd', 'a']) // 맨 끝
  expect(reorderIds(ids, 'd', 'a', false)).toEqual(['d', 'a', 'b', 'c']) // 맨 앞
  expect(reorderIds(ids, 'b', 'b', true)).toBeNull() // 자기 자신
  expect(reorderIds(ids, 'b', 'x', true)).toBeNull() // 다른 부모
  expect(reorderIds(ids, 'b', 'c', false)).toBeNull() // 옮겨도 그대로
  expect(reorderIds(ids, 'b', 'a', true)).toBeNull()
})

it('siblingsOf: 최상위의 남의 개인 폴더와 고리·고아로 올린 폴더는 최상위 형제에서 빠진다', () => {
  const view = splitPinned(
    buildTree({
      folders: [
        folder('f-1', null, '가', 1),
        { ...folder('p-me', null, '내 것', 2), owner_id: 'u-me' },
        { ...folder('p-other', null, '받은 것', 3), owner_id: 'u-2', allowed_users: ['u-me'] },
        folder('o-1', 'f-없음', '고아'),
      ],
      docs: [],
    }),
  )
  expect(siblingsOf(view, { kind: 'folder', id: 'f-1' }, 5, 'u-me')?.ids).toEqual([
    'f-1',
    'p-me',
  ])
  expect(siblingsOf(view, { kind: 'folder', id: 'p-other' }, 5, 'u-me')).toBeNull()
  expect(siblingsOf(view, { kind: 'folder', id: 'o-1' }, 5, 'u-me')).toBeNull()
})

it('siblingsOf: 잘린 미리보기는 보내는 목록은 전체, 이웃은 화면에 그린 앞 N 개에서 찾는다', () => {
  const at = (id: string, day: number): DocSummary => ({
    ...doc(id, 'f', id),
    updated_at: `2026-09-${String(day).padStart(2, '0')}T00:00:00Z`,
  })
  const view = splitPinned(
    buildTree({
      folders: [folder('f', null, '폴더')],
      docs: [at('a', 1), at('b', 5), at('c', 3), at('d', 4)],
    }),
  )
  // 정한 순서가 없고 넘치니 최근순. 화면에는 앞 2개(b·d)와, 열려 있으면 덧붙은 a 가 보인다.
  const s = siblingsOf(view, { kind: 'doc', id: 'a' }, 2, 'u-me')!
  expect(s.ids).toEqual(['b', 'd', 'c', 'a'])
  // 덧붙은 열린 문서(a)는 실제 자리가 미리보기 밖이라 이웃 목록에 없다.
  expect(s.shown).toEqual(['b', 'd'])
  // 보이는 이웃 바로 앞에 끼워도 보내는 것은 전체 목록이다.
  expect(reorderIds(s.ids, 'd', 'b', false)).toEqual(['d', 'b', 'c', 'a'])
})

it('dropSlot: 문서 줄은 반으로, 폴더 줄은 위·아래 1/4 만 끼우기', () => {
  expect(dropSlot('doc', 100, 100, 28)).toBe('before')
  expect(dropSlot('doc', 113, 100, 28)).toBe('before')
  expect(dropSlot('doc', 115, 100, 28)).toBe('after')
  expect(dropSlot('folder', 105, 100, 28)).toBe('before')
  expect(dropSlot('folder', 114, 100, 28)).toBe('into')
  expect(dropSlot('folder', 125, 100, 28)).toBe('after')
  // 펼친 폴더의 아래 1/4 은 뒤가 아니라 안으로(선과 실제 자리가 어긋나지 않게).
  expect(dropSlot('folder', 125, 100, 28, true)).toBe('into')
  expect(dropSlot('folder', 105, 100, 28, true)).toBe('before')
})
