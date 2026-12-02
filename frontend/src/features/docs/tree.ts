import type { DocSummary, DocTreeData, Folder } from './types'

/**
 * 사이드바에 그릴 한 줄. 폴더는 자식을 담고, 문서는 잎이다.
 *
 * 서버는 폴더 목록과 문서 목록을 따로 준다(`GET /tree`). 화면이 그리려면 하나로 접어야 한다.
 */
export type TreeNode =
  { kind: 'folder'; folder: Folder; children: TreeNode[] } | { kind: 'doc'; doc: DocSummary }

function titleOf(node: TreeNode): string {
  return node.kind === 'folder' ? node.folder.title : node.doc.title
}

/**
 * 폴더는 폴더끼리, 문서는 문서끼리(폴더가 앞) `sort` 순, 같으면 이름순. 0 은 「손대지 않음」이라
 * 순서를 정한 적 없는 것은 맨 위에 이름순으로 온다(백엔드 README 84).
 */
function ordered(nodes: TreeNode[]): TreeNode[] {
  const sortOf = (node: TreeNode) => (node.kind === 'folder' ? node.folder.sort : node.doc.sort)
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
    return sortOf(a) - sortOf(b) || titleOf(a).localeCompare(titleOf(b))
  })
}

/**
 * 폴더·문서를 트리로 접는다.
 *
 * 부모를 잃은 폴더·문서(지워졌거나 안 온 것)는 최상위로 올린다. 트리에서 사라지면 열 방법이
 * 없어진다. 휴지통에 든 문서는 빼되, 그건 서버가 이미 빼고 주는 것이라 안전망이다.
 */
export function buildTree({ folders, docs }: DocTreeData): TreeNode[] {
  const source = new Map(folders.map((folder) => [folder.id, folder]))

  /*
   * 고리 안에 있는 폴더는 부모를 무시하고 최상위로 올린다.
   *
   * 서로를 부모로 삼은 폴더 둘은 각자 "부모가 있으니" 서로의 자식이 되어 최상위에 못 들어간다.
   * 그대로 두면 그 가지가 화면에서 사라지고, 게다가 자식을 따라 그리다 무한 재귀에 빠진다.
   * 서버가 막지만(`_assert_no_cycle`) 동시에 들어온 이동 두 건이 이미 고리를 만든 경우는
   * 서버도 인정한다. 고아 노드와 같은 취급으로 끌어올린다.
   */
  const inCycle = (folder: Folder): boolean => {
    const seen = new Set<string>([folder.id])
    let current = folder.parent_id ? source.get(folder.parent_id) : undefined
    while (current) {
      if (seen.has(current.id)) return true
      seen.add(current.id)
      current = current.parent_id ? source.get(current.parent_id) : undefined
    }
    return false
  }

  const byId = new Map<string, { kind: 'folder'; folder: Folder; children: TreeNode[] }>(
    folders.map((folder) => [folder.id, { kind: 'folder', folder, children: [] }]),
  )
  const roots: TreeNode[] = []

  for (const node of byId.values()) {
    const parentId = inCycle(node.folder) ? null : node.folder.parent_id
    const parent = parentId ? byId.get(parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }

  for (const doc of docs) {
    if (doc.deleted_at) continue
    const node: TreeNode = { kind: 'doc', doc }
    const parent = byId.get(doc.folder_id)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }

  for (const node of byId.values()) node.children = ordered(node.children)
  return ordered(roots)
}

/** 최상위부터 이 문서까지의 폴더 사슬. 순환 참조가 생겨도 멈춘다. */
export function foldersTo(docId: string | undefined, { folders, docs }: DocTreeData): Folder[] {
  const doc = docId ? docs.find((d) => d.id === docId) : undefined
  if (!doc) return []

  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const path: Folder[] = []
  const seen = new Set<string>()

  let current = byId.get(doc.folder_id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parent_id ? byId.get(current.parent_id) : undefined
  }
  return path
}

/** 열려 있는 문서까지의 폴더 id들. 트리에서 그 경로를 펼쳐 두는 데 쓴다. */
export function ancestorsOf(docId: string | undefined, data: DocTreeData): string[] {
  return foldersTo(docId, data).map((folder) => folder.id)
}

/** 폴더만 위에서 아래로 편 목록과 깊이. 새 문서를 넣을 폴더를 고르는 목록이 쓴다. */
export function folderRows(tree: TreeNode[], depth = 0): { folder: Folder; depth: number }[] {
  return tree.flatMap((node) =>
    node.kind === 'folder'
      ? [{ folder: node.folder, depth }, ...folderRows(node.children, depth + 1)]
      : [],
  )
}

/** 사이드바 트리의 문서·폴더 하나. 끌어 옮기기와 우클릭 메뉴가 대상을 이것으로 가리킨다. */
export interface TreeItem {
  kind: 'doc' | 'folder'
  id: string
}

/**
 * 이것을 이 폴더로 옮길 수 있는지. `targetId` 가 null 이면 최상위다. `meId` 는 지금 사람.
 *
 * 문서는 폴더 안에만 산다. 폴더는 자기 자신이나 자기 아래로 못 간다(서버도 422 로 막는다).
 * 이미 있는 자리는 옮길 것이 없으니 놓을 자리로 치지 않는다.
 *
 * 개인 폴더(백엔드 README 72·74)의 경계는 「어느 개인 폴더냐」로 본다. 폴더는 공용과 개인 사이를 못
 * 넘고 개인 폴더 자체는 최상위를 못 떠난다(422). 개인 폴더끼리, 그리고 문서가 경계를 넘을 때는 걸린
 * 개인 폴더들의 주인만 옮긴다(403). 같이 볼 사람은 같은 개인 폴더 안에서만 옮긴다.
 */
export function canDrop(
  item: TreeItem,
  targetId: string | null,
  { folders, docs }: DocTreeData,
  meId: string,
): boolean {
  const rootOf = (id: string | null) => (id ? privateRootOf(folders, id) : null)
  // 경계를 넘으면(밖↔안, 개인 폴더끼리) 걸린 개인 폴더들이 전부 내 것이어야 한다(`require_same_private_root`).
  const mayCross = (from: string, to: string) => {
    const was = rootOf(from)
    const now = rootOf(to)
    return was?.id === now?.id || [was, now].every((root) => !root || root.owner_id === meId)
  }
  if (item.kind === 'doc') {
    const doc = docs.find((d) => d.id === item.id)
    if (!doc || targetId === null || doc.folder_id === targetId) return false
    return mayCross(doc.folder_id, targetId)
  }

  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const folder = byId.get(item.id)
  if (!folder || folder.parent_id === targetId || folder.owner_id) return false
  if (!!rootOf(folder.id) !== !!rootOf(targetId)) return false
  if (targetId && !mayCross(folder.id, targetId)) return false

  // 놓을 폴더에서 위로 올라가다 끌고 있는 폴더를 만나면 자기 아래다.
  const seen = new Set<string>()
  let current = targetId ? byId.get(targetId) : undefined
  while (current && !seen.has(current.id)) {
    if (current.id === item.id) return false
    seen.add(current.id)
    current = current.parent_id ? byId.get(current.parent_id) : undefined
  }
  return true
}

/** 사이드바가 그리는 두 덩이. 맨 위 「고정」 묶음과 그 밖의 본 목록. */
export interface SidebarTree {
  pinned: TreeNode[]
  main: TreeNode[]
}

const pinnedAt = (node: TreeNode) => (node.kind === 'folder' ? node.folder : node.doc).pinned_at

/**
 * 상단에 고정된 폴더·문서(백엔드 README 81)를 본 목록에서 빼 「고정」 묶음으로 가른다. 깊은 곳의 것도
 * 원래 자리에서 빠지고 묶음에만 나온다. 고정 폴더는 하위 트리를 데리고 가되, 그 안에 또 고정된 것은
 * 묶음에 따로 나오니 하위에서도 뺀다. 묶음은 고정한 순(오래된 것 먼저)이다.
 *
 * 사이드바만 쓴다. 폴더 목록 화면·새 문서 폴더 고르기는 `buildTree` 의 전체 트리를 그대로 쓴다.
 */
export function splitPinned(tree: TreeNode[]): SidebarTree {
  const pinned: TreeNode[] = []
  const strip = (nodes: TreeNode[]): TreeNode[] =>
    nodes.flatMap((node) => {
      const kept: TreeNode =
        node.kind === 'folder' ? { ...node, children: strip(node.children) } : node
      if (!pinnedAt(node)) return [kept]
      pinned.push(kept)
      return []
    })
  const main = strip(tree)
  const at = (node: TreeNode) => Date.parse(pinnedAt(node) ?? '')
  return { pinned: pinned.sort((a, b) => at(a) - at(b)), main }
}

/** 최근 수정순. */
export const byRecent = (a: DocSummary, b: DocSummary) => b.updated_at.localeCompare(a.updated_at)

export type FolderNode = TreeNode & { kind: 'folder' }

/**
 * 트리에서 이 폴더의 노드. 폴더 목록 화면이 하위 폴더를 사이드바와 같은 순서·같은 고리 처리로
 * 그리려고 쓴다(`parent_id` 를 따로 거르면 고리가 있을 때 두 화면이 어긋난다).
 */
export function findFolder(tree: TreeNode[], id: string): FolderNode | undefined {
  for (const node of tree) {
    if (node.kind !== 'folder') continue
    if (node.folder.id === id) return node
    const found = findFolder(node.children, id)
    if (found) return found
  }
  return undefined
}

/** 폴더 줄에 적는 「폴더 2개 · 문서 3개」. 바로 아래 것만 센다. 둘 다 없으면 「비어 있음」. */
export function folderSummary(node: FolderNode): string {
  const folders = node.children.filter((c) => c.kind === 'folder').length
  const docs = node.children.length - folders
  return (
    [folders && `폴더 ${folders}개`, docs && `문서 ${docs}개`].filter(Boolean).join(' · ') ||
    '비어 있음'
  )
}

/**
 * 사이드바가 한 폴더의 문서를 늘어놓는 전체 순서. 누가 순서를 정한 폴더(하나라도 `sort > 0`)거나
 * `limit` 개 이하면 트리 순서(sort·이름) 그대로, 아니면 최근 수정순이다. 주간 보고처럼 매주 쌓이는
 * 폴더는 최근 것이 위로 와야 미리보기(`previewDocs`)가 쓸모 있다. 순서 바꾸기도 이 목록을 바탕으로
 * 삼는다(화면에 보이는 순서와 저장되는 순서가 같아야 한다).
 */
export function sidebarDocs(docs: DocSummary[], limit: number): DocSummary[] {
  if (docs.length <= limit || docs.some((d) => d.sort > 0))
    return [...docs].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title))
  return [...docs].sort(byRecent)
}

/**
 * 사이드바 폴더에 펼쳐 둘 문서. `sidebarDocs` 의 앞 `limit` 개만 보이고 나머지는 폴더 목록 화면
 * (`/docs?folder=`)으로 넘긴다. 사이드바를 끝없이 늘이지 않게 한다. 지금 열린 문서는 밀려났어도
 * 빼지 않는다. 빠지면 어디를 보고 있는지 잃는다.
 */
export function previewDocs(docs: DocSummary[], limit: number, openId?: string): DocSummary[] {
  const all = sidebarDocs(docs, limit)
  const shown = all.slice(0, limit)
  const open = all.find((d) => d.id === openId)
  if (open && !shown.includes(open)) shown.push(open)
  return shown
}

/**
 * 사이드바에서 이것과 같은 부모·같은 종류인 형제의 id(화면 순서). `ids` 는 순서 바꾸기가 서버에 적어
 * 보낼 전체 목록이고, `shown` 은 그중 화면에 그린 것(문서는 미리보기 앞 `limit` 개)이다. 끼우기와
 * 「위로/아래로 이동」의 이웃은 `shown` 에서 찾는다. 미리보기 끝에 덧붙은 열린 문서는 `shown` 밖이다.
 * 고정으로 빠진 것은 들어가지 않는다(안 적으면 서버가 그대로 둔다). 고정 묶음 맨 위 줄끼리와 최상위의
 * 문서(부모가 없는 고아)는 순서를 정할 자리가 없어 `null` 이다.
 *
 * 최상위에서는 남의 개인 폴더(서버가 자리를 안 바꾼다)와 고리·고아로 올려 그린 폴더(`parent_id` 가
 * 있어 서버의 최상위 조건에 안 맞는다)를 뺀다(백엔드 README 84). 그 줄 자체도 `null` 이다.
 */
export function siblingsOf(
  { pinned, main }: SidebarTree,
  item: TreeItem,
  limit: number,
  meId: string,
): { parentId: string | null; ids: string[]; shown: string[] } | null {
  const idsIn = (nodes: TreeNode[]) =>
    item.kind === 'folder'
      ? nodes.flatMap((n) => (n.kind === 'folder' ? [n.folder.id] : []))
      : sidebarDocs(
          nodes.flatMap((n) => (n.kind === 'doc' ? [n.doc] : [])),
          limit,
        ).map((d) => d.id)
  const found = (parentId: string | null, ids: string[]) => ({
    parentId,
    ids,
    shown: item.kind === 'doc' ? ids.slice(0, limit) : ids,
  })
  const roots = idsIn(
    main.filter(
      (n) =>
        n.kind === 'folder' &&
        n.folder.parent_id === null &&
        !(n.folder.owner_id && n.folder.owner_id !== meId),
    ),
  )
  if (item.kind === 'folder' && roots.includes(item.id)) return found(null, roots)
  const walk = (nodes: TreeNode[]): ReturnType<typeof found> | null => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue
      const ids = idsIn(node.children)
      if (ids.includes(item.id)) return found(node.folder.id, ids)
      const deeper = walk(node.children)
      if (deeper) return deeper
    }
    return null
  }
  return walk([...pinned, ...main])
}

/**
 * 형제 목록에서 `moved` 를 `target` 의 앞(`after` 가 false)이나 뒤로 옮긴 id 배열. 둘 중 하나가
 * 목록에 없거나(다른 부모·다른 종류) 자기 자신이거나 옮겨도 그대로면 `null`.
 */
export function reorderIds(
  ids: string[],
  moved: string,
  target: string,
  after: boolean,
): string[] | null {
  if (moved === target || !ids.includes(moved) || !ids.includes(target)) return null
  const rest = ids.filter((id) => id !== moved)
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, moved)
  return rest.join() === ids.join() ? null : rest
}

/**
 * 끄는 포인터가 줄의 어디쯤인지로 정하는 놓을 자리. `y` 는 포인터, `top`·`height` 는 그 줄이다.
 * 문서 줄은 위쪽 절반이면 앞, 아래쪽 절반이면 뒤. 폴더 줄은 위 1/4 이면 앞, 아래 1/4 이면 뒤,
 * 가운데는 그 폴더 안으로 옮기기(`into`)다. 펼친 폴더의 아래 1/4 도 안으로다. 선은 머리 줄 밑에
 * 그어지는데 실제로는 하위 전체 뒤로 가서 어긋난다.
 */
export function dropSlot(
  kind: TreeItem['kind'],
  y: number,
  top: number,
  height: number,
  expanded = false,
): 'before' | 'after' | 'into' {
  const at = (y - top) / height
  if (kind === 'doc') return at < 0.5 ? 'before' : 'after'
  return at < 0.25 ? 'before' : at > 0.75 && !expanded ? 'after' : 'into'
}

export const MIN_ROLE_LABEL: Record<Folder['min_role'], string> = {
  member: '전원',
  lead: '팀장 이상',
  exec: '임원',
}

/**
 * 폴더에 직접 건 열람 제한(백엔드 #421)의 설명. 「전원 열람」이고 지정한 사람도 없으면 `null`.
 * 볼 수 있는 사람 = 등급이 기준 이상이거나 지정한 사람이다. 상위 폴더에서 물려받은 제한은 보지 않는다
 * (자물쇠는 직접 건 폴더에만 단다).
 */
export function folderAccessLabel(folder: Folder): string | null {
  const people = folder.allowed_users.length
  // 개인 폴더(백엔드 README 72·74). 주인과 주인이 고른 사람만 본다. 등급은 걸리지 않는다.
  if (folder.owner_id) return `열람: 주인${people ? ` + 지정한 ${people}명` : '만'}`
  if (folder.min_role === 'member' && !people) return null
  const role = MIN_ROLE_LABEL[folder.min_role] ?? folder.min_role
  return `열람: ${role}${people ? ` + 지정한 ${people}명` : ''}`
}

/** 이 폴더가 든 개인 폴더(최상위). 개인 폴더 밖이면 `null`. 개인 폴더는 최상위에만 있다. */
export function privateRootOf(folders: Folder[], id: string): Folder | null {
  const byId = new Map(folders.map((f) => [f.id, f]))
  let cursor = byId.get(id)
  // 깊이 상한은 고리 방어다(서버의 `_assert_no_cycle` 과 같은 64).
  for (let depth = 0; cursor && depth < 64; depth += 1) {
    if (!cursor.parent_id) return cursor.owner_id ? cursor : null
    cursor = byId.get(cursor.parent_id)
  }
  return null
}

/**
 * 열람 권한 창에서 고친 것 중 서버에 보낼 칸만. 안 바뀌었으면 `null`.
 *
 * 「전원」이면 사람 지정을 비운다. 등급이 전원이면 지정한 사람은 열람에 아무 뜻이 없고, 서버는 그
 * 폴더를 제한 폴더로 쳐서 이동만 임원으로 막는다. 사람 지정은 전체 교체라 화면 명단에 없는 사람
 * (비활성 계정, 나)도 `picked` 에 그대로 실려 와야 지워지지 않는다.
 */
export function folderAccessChange(
  folder: Folder,
  minRole: Folder['min_role'],
  picked: string[],
): { min_role?: Folder['min_role']; allowed_users?: string[] } | null {
  // 개인 폴더는 등급이 늘 전원(member)인 채로 볼 사람만 고른다. 「전원이면 비운다」는 등급 폴더의 규칙이다.
  const people = minRole === 'member' && !folder.owner_id ? [] : [...new Set(picked)].sort()
  const change: { min_role?: Folder['min_role']; allowed_users?: string[] } = {}
  if (minRole !== folder.min_role) change.min_role = minRole
  if (people.join() !== [...folder.allowed_users].sort().join()) change.allowed_users = people
  return Object.keys(change).length ? change : null
}
