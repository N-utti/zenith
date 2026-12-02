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
  pinnedItems,
  previewDocs,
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

  expect(previewDocs(docs, 5)).toBe(docs)
  expect(previewDocs(docs, 2).map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 2, 'a').map((d) => d.id)).toEqual(['b', 'd', 'a'])
  // 이미 보이는 문서, 다른 폴더의 문서는 덧붙이지 않는다.
  expect(previewDocs(docs, 2, 'b').map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 2, 'zz').map((d) => d.id)).toEqual(['b', 'd'])
  expect(previewDocs(docs, 4)).toBe(docs)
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

it('pinnedItems 는 고정된 폴더·문서만 고정한 순(오래된 것 먼저)으로 준다', () => {
  const at = (iso: string) => ({ pinned_at: iso })
  const pinned: DocTreeData = {
    folders: [
      { ...folder('f-1', null, '위키'), ...at('2026-12-02T00:00:00Z') },
      folder('f-2', null, '팀'),
    ],
    docs: [
      { ...doc('d-1', 'f-1', '규칙'), ...at('2026-12-03T00:00:00Z') },
      { ...doc('d-2', 'f-1', '안내'), ...at('2026-12-01T00:00:00+09:00') },
      // 휴지통 문서는 고정돼 있어도 빠진다.
      { ...doc('d-3', 'f-1', '지운 것', '2026-12-04T00:00:00Z'), ...at('2026-11-01T00:00:00Z') },
      doc('d-4', 'f-1', '보통'),
    ],
  }
  expect(
    pinnedItems(pinned).map((item) => (item.kind === 'doc' ? item.doc.id : item.folder.id)),
  ).toEqual(['d-2', 'f-1', 'd-1'])
  expect(pinnedItems({ folders: [], docs: [] })).toEqual([])
})
