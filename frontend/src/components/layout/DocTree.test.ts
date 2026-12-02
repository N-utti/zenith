import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { ToastContext, type ToastApi } from '@/components/ui/ToastContext'
import { AuthContext, type AuthValue } from '@/features/auth/AuthContext'
import { docKeys } from '@/features/docs/api'
import type { DocTreeData } from '@/features/docs/types'
import { DocTree } from './DocTree'

const api = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const auth = {
  user: { id: 'me', name: '나', role: 'member' },
  status: 'authenticated',
} as unknown as AuthValue
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() } satisfies ToastApi
const tree = {
  folders: [
    { id: 'f-1', parent_id: null, title: '기획', sort: 0, min_role: 'member', allowed_users: [] },
  ],
  docs: [],
} as unknown as DocTreeData

let root: Root | undefined
beforeEach(() => vi.clearAllMocks())
afterEach(() => act(() => root?.unmount()))

/** 지금 주소와 넘긴 state 를 찍어 둔다. 새 문서로 넘어갔는지 여기서 읽는다. */
function Probe() {
  const { pathname, state } = useLocation()
  return createElement('output', { 'data-path': pathname, 'data-state': JSON.stringify(state) })
}

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })

/** `qc` 를 넘기면 그 캐시로 다시 그린다(편집기를 드나들 때 트리가 새로 마운트되는 것). */
function render(qc = newClient(), data: DocTreeData = tree) {
  qc.setQueryData(docKeys.tree, data)
  const container = document.createElement('div')
  root = createRoot(container)
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          AuthContext,
          { value: auth },
          createElement(
            ToastContext,
            { value: toast },
            createElement(
              MemoryRouter,
              { initialEntries: ['/'] },
              createElement(DocTree),
              createElement(Probe),
            ),
          ),
        ),
      ),
    ),
  )
  return container
}

/** 바탕화면에서 파일을 끌어 와 놓는다. jsdom 에 DataTransfer 가 없어 필요한 칸만 붙인다. */
function dropFiles(target: Element, files: File[]) {
  for (const type of ['dragover', 'drop']) {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', {
      value: { types: ['Files'], files, dropEffect: 'none' },
    })
    target.dispatchEvent(e)
  }
}

const folderRow = (c: HTMLElement) => c.querySelector('[data-drop="f-1"]')!

/** 가져오기 요청마다 파일 이름을 제목으로 한 문서를 돌려준다. 그 밖의 요청(트리 다시 받기)에는 트리. */
function serveImports(fail: Record<string, string> = {}) {
  let n = 0
  api.mockImplementation((path: string, init?: { body: FormData }) => {
    if (path !== '/docs/import') return Promise.resolve(tree)
    const name = (init!.body.get('file') as File).name
    if (fail[name]) return Promise.reject(new ApiError(422, fail[name]))
    const title = name.replace(/\.[^.]+$/, '')
    return Promise.resolve({
      doc: { id: `d-${++n}`, title },
      truncated: title === '긴 표',
      file: {},
    })
  })
}
const imports = () =>
  api.mock.calls.filter(([p]) => p === '/docs/import') as [string, { body: FormData }][]
const probe = (c: HTMLElement) => c.querySelector('output')!.dataset

test('폴더에 파일 하나를 놓으면 그 폴더로 가져와 새 문서를 연다(본문은 서버가 심었다)', async () => {
  serveImports()
  const container = render()
  const file = new File(['x'], '긴 표.docx')

  await act(async () => dropFiles(folderRow(container), [file]))

  const [[, init]] = imports()
  expect(init.body.get('file')).toBe(file)
  expect(init.body.get('folder_id')).toBe('f-1')
  expect(probe(container).path).toBe('/docs/d-1')
  // 본문은 서버가 심었으니 초안을 넘기지 않는다(README 61).
  expect(probe(container).state).toBe('null')
  expect(toast.info).toHaveBeenCalledOnce()
})

test('여러 파일은 하나씩 차례로 가져오고, 보던 화면에 남아 결과만 알린다', async () => {
  serveImports({ 'b.xlsx': '빈 파일입니다.' })
  const container = render()
  await act(async () =>
    dropFiles(folderRow(container), [
      new File(['a'], 'a.docx'),
      new File(['b'], 'b.xlsx'),
      new File(['c'], 'c.png'),
      new File(['d'], 'd.hwpx'),
      new File(['e'], 'e.pdf'),
    ]),
  )

  // 형식이 아닌 png 는 보내지 않고, 나머지는 놓은 순서대로.
  expect(imports().map(([, i]) => (i.body.get('file') as File).name)).toEqual([
    'a.docx',
    'b.xlsx',
    'd.hwpx',
    'e.pdf',
  ])
  expect(probe(container).path).toBe('/')
  // 성공 수와 실패 목록을 한 토스트에(따로 띄우면 성공이 실패 뒤에 접힌다).
  expect(toast.success).not.toHaveBeenCalled()
  const [message] = toast.error.mock.calls[0] as [string]
  expect(message).toMatch(/^3개를 가져왔습니다\. /)
  expect(message).toContain('b.xlsx(빈 파일입니다.)')
  expect(message).toContain('c.png')
})

test('가져오는 도중 트리가 새로 마운트돼도 진행 표시와 중복 막기가 남는다', async () => {
  api.mockImplementation((path: string) =>
    path === '/docs/import' ? new Promise(() => {}) : Promise.resolve(tree),
  )
  const qc = newClient()
  const first = render(qc)
  await act(async () => dropFiles(folderRow(first), [new File(['a'], 'a.docx')]))
  act(() => root!.unmount())

  const second = render(qc)
  expect(second.querySelector('[aria-label="파일 가져오는 중"]')).not.toBeNull()
  await act(async () => dropFiles(folderRow(second), [new File(['b'], 'b.docx')]))
  expect(api.mock.calls.filter(([p]) => p === '/docs/import')).toHaveLength(1)
  expect(toast.info).toHaveBeenCalledOnce()
})

test('docx·xlsx·hwpx·hwp·pdf 가 아니면 올리지 않고 바로 알린다', async () => {
  const container = render()
  await act(async () => dropFiles(folderRow(container), [new File(['a'], '사진.png')]))
  expect(api).not.toHaveBeenCalled()
  expect(toast.error).toHaveBeenCalledOnce()
})

test('여러 파일은 앞 파일이 끝나야 다음을 보내고, 폴더 줄에 몇 번째인지 보인다', async () => {
  // 서버 동시 변환 칸이 둘이라 한꺼번에 보내면 429. 요청을 손으로 하나씩 풀어 순서를 본다.
  const pending: (() => void)[] = []
  api.mockImplementation((path: string) =>
    path === '/docs/import'
      ? new Promise((resolve) =>
          pending.push(() => resolve({ doc: { id: 'd', title: 't' }, truncated: false, file: {} })),
        )
      : Promise.resolve(tree),
  )
  const container = render()
  const progress = () => container.querySelector('[aria-label="파일 가져오는 중"]')?.textContent
  await act(async () =>
    dropFiles(folderRow(container), [new File(['a'], 'a.docx'), new File(['b'], 'b.docx')]),
  )
  expect(imports()).toHaveLength(1)
  expect(progress()).toBe('1/2')

  // 진행 표시는 캐시 알림이 다음 박자(setTimeout 0)에 다시 그린다. 전체 테스트를 같이 돌리면 한 박자로는
  // 모자랄 때가 있어 그려질 때까지 박자를 넘긴다.
  await act(async () => pending[0]!())
  await vi.waitFor(async () => {
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(progress()).toBe('2/2')
  })
  expect(imports()).toHaveLength(2)
})

test('하루 상한(429)처럼 파일과 상관없는 거절이면 남은 파일은 보내지 않는다', async () => {
  api.mockImplementation((path: string) =>
    path === '/docs/import'
      ? Promise.reject(new ApiError(429, '오늘 올릴 수 있는 파일 수를 넘었습니다.'))
      : Promise.resolve(tree),
  )
  const container = render()
  await act(async () =>
    dropFiles(folderRow(container), [
      new File(['a'], 'a.docx'),
      new File(['b'], 'b.docx'),
      new File(['c'], 'c.docx'),
    ]),
  )
  expect(imports()).toHaveLength(1)
  expect(toast.error.mock.calls[0]![0]).toContain('나머지 2개(보내지 않음)')
})

test('hwp 변환기가 멎으면(503) 남은 hwp 만 건너뛰고 다른 형식은 보낸다', async () => {
  api.mockImplementation((path: string, init?: { body: FormData }) => {
    if (path !== '/docs/import') return Promise.resolve(tree)
    const file = init!.body.get('file') as File
    return file.name.endsWith('.hwp')
      ? Promise.reject(
          new ApiError(503, 'hwp 변환기에 연결할 수 없습니다.', { code: 'HWP_UNAVAILABLE' }),
        )
      : Promise.resolve({ doc: { id: 'd', title: 't' }, truncated: false, file: {} })
  })
  const container = render()
  await act(async () =>
    dropFiles(folderRow(container), [
      new File(['a'], 'a.hwp'),
      new File(['b'], 'b.hwp'),
      new File(['c'], 'c.docx'),
    ]),
  )
  expect(imports().map(([, init]) => (init.body.get('file') as File).name)).toEqual([
    'a.hwp',
    'c.docx',
  ])
  const note = toast.error.mock.calls[0]![0] as string
  expect(note).toContain('a.hwp(hwp 변환기에 연결할 수 없습니다.)')
  expect(note).toContain('b.hwp(hwp 변환기에 연결할 수 없음)')
  expect(note).toContain('1개를 가져왔습니다')
})

test('hwp 하나만 올려 변환기가 멎으면 서버 문구를 그대로 띄운다', async () => {
  const why = 'hwp 변환기에 연결할 수 없습니다. 잠시 후 다시 시도하거나 hwpx 로 저장해 올려 주세요.'
  api.mockImplementation((path: string) =>
    path === '/docs/import'
      ? Promise.reject(new ApiError(503, why, { code: 'HWP_UNAVAILABLE' }))
      : Promise.resolve(tree),
  )
  const container = render()
  await act(async () => dropFiles(folderRow(container), [new File(['a'], 'a.hwp')]))
  expect(toast.error).toHaveBeenCalledWith(why)
})

test('코드 없는 503(프록시 등)은 변환기 장애로 보지 않고 남은 파일을 보내지 않는다', async () => {
  api.mockImplementation((path: string) =>
    path === '/docs/import' ? Promise.reject(new ApiError(503, '')) : Promise.resolve(tree),
  )
  const container = render()
  await act(async () =>
    dropFiles(folderRow(container), [new File(['a'], 'a.hwp'), new File(['b'], 'b.docx')]),
  )
  expect(imports()).toHaveLength(1)
  expect(toast.error.mock.calls[0]![0]).toContain('나머지 1개(보내지 않음)')
})

/** 줄을 우클릭해 메뉴를 열고, 메뉴에 초점이 있는 채로 Delete 를 누른다. */
function deleteFromMenu(row: Element) {
  // jsdom 에 없는 둘. 메뉴는 뜬 자리 밑의 줄을, 문서 메뉴는 화면 폭을 본다.
  document.elementsFromPoint ??= () => []
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia
  act(() => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }),
    )
  })
}

test('폴더 우클릭 메뉴에서 Delete 를 누르면 폴더 지우기를 누른 것과 같다', async () => {
  api.mockResolvedValue(undefined)
  const container = render()
  deleteFromMenu(container.querySelector('a[data-drag="folder"]')!)
  // 뮤테이션은 한 박자 뒤에 요청을 보낸다.
  await act(async () => {})
  expect(api).toHaveBeenCalledWith('/folders/f-1', { method: 'DELETE' })
})

test('문서 우클릭 메뉴에서 Delete 를 누르면 휴지통 확인 창이 뜨고 초점이 휴지통으로 버튼에 간다(엔터가 그 버튼을 누른다)', () => {
  const container = render(newClient(), {
    ...tree,
    docs: [{ id: 'd-1', folder_id: 'f-1', title: '회의록', updated_at: '2026-11-16T00:00:00Z' }],
  } as unknown as DocTreeData)
  // 펼침 상태는 모듈 전역이라 앞 테스트(파일 가져오기)가 펼쳐 뒀을 수 있다.
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click())

  deleteFromMenu(container.querySelector('a[data-drag="doc"]')!)

  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement?.textContent).toBe('휴지통으로')
  expect(api).not.toHaveBeenCalled()
})

/** 줄을 우클릭해 메뉴를 연다. 메뉴의 항목 이름들을 돌려준다. */
function openMenu(row: Element) {
  document.elementsFromPoint ??= () => []
  window.matchMedia ??= (() => ({ matches: false })) as unknown as typeof window.matchMedia
  act(() => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  return [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)
}

const lockedTree = {
  ...tree,
  docs: [
    {
      id: 'd-1',
      folder_id: 'f-1',
      title: '취업규칙',
      updated_at: '2026-11-16T00:00:00Z',
      locked: true,
    },
  ],
} as unknown as DocTreeData

test('잠긴 문서는 자물쇠가 보이고, 메뉴에 이름 변경·옮기기·휴지통이 없다(사원에게는 잠금 항목도 없다)', () => {
  const container = render(newClient(), lockedTree)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click())
  const row = container.querySelector('a[data-drag="doc"]')!
  expect(row.querySelector('[aria-label="잠긴 문서"]')).not.toBeNull()

  const items = openMenu(row)
  expect(items).not.toContain('이름 변경')
  expect(items).not.toContain('다른 폴더로 옮기기')
  expect(items).not.toContain('휴지통으로')
  expect(items).not.toContain('잠금 풀기')
  expect(items).toContain('링크 복사')
})

test('임원은 문서 메뉴에서 잠그고 풀 수 있다', async () => {
  auth.user!.role = 'exec'
  try {
    // 잠금을 바꾼 뒤 트리를 다시 받는다. 그 요청에는 트리를 준다.
    api.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/docs/d-1' ? { id: 'd-1', title: '취업규칙', locked: false } : lockedTree,
      ),
    )
    const container = render(newClient(), lockedTree)
    act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click())
    openMenu(container.querySelector('a[data-drag="doc"]')!)
    const unlock = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent === '잠금 풀기',
    )!
    act(() => unlock.click())
    await act(async () => {})
    expect(api).toHaveBeenCalledWith('/docs/d-1', {
      method: 'PATCH',
      body: JSON.stringify({ locked: false }),
    })
    expect(toast.success).toHaveBeenCalledWith('취업규칙 문서 잠금을 풀었습니다.')
  } finally {
    auth.user!.role = 'member'
  }
})

test('폴더 이름을 누르면 펼쳐진 폴더가 접힌다(화살표가 아니어도)', () => {
  const container = render()
  const name = container.querySelector<HTMLAnchorElement>('a[data-drag="folder"]')!
  const expanded = () =>
    folderRow(container).querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')
  // 펼침 상태는 모듈 전역이라 앞 테스트가 접어 뒀을 수 있다. 펼친 데서 시작한다.
  if (expanded() === 'false') act(() => name.click())
  expect(expanded()).toBe('true')

  act(() => name.click())

  expect(expanded()).toBe('false')
  // 접으면서도 폴더 목록 화면으로 가는 것은 그대로다.
  expect(probe(container).path).toBe('/docs')
})

const pinnedTree = {
  folders: [{ ...tree.folders[0], pinned_at: '2026-12-02T09:00:00Z' }],
  docs: [{ ...lockedTree.docs[0], pinned_at: '2026-12-01T09:00:00Z' }],
} as unknown as DocTreeData

test('고정한 폴더·문서는 맨 위 「고정」 묶음에만 고정한 순으로 보이고, 원래 자리에서는 빠진다', () => {
  const container = render(newClient(), pinnedTree)
  const group = container.querySelector('[role="group"][aria-label="고정"]')!
  const rows = [...group.querySelectorAll<HTMLElement>('a[data-drag]')]
  // 아이콘의 대체 글(title)을 빼고 이름 칸만 읽는다.
  expect(rows.map((el) => el.lastElementChild?.textContent)).toEqual(['취업규칙', '기획'])
  // 진짜 줄이다. 끌리고, 폴더는 놓을 자리이고 펼칠 수 있다.
  expect(rows[0].getAttribute('href')).toBe('/docs/d-1')
  expect(group.querySelector('[data-drop="f-1"] button[aria-expanded]')).not.toBeNull()
  // 두 번 보이지 않는다. 고정 폴더 안에 든 고정 문서도 그 폴더 아래에는 없다.
  expect(container.querySelectorAll('[data-drop="f-1"]')).toHaveLength(1)
  expect(container.querySelectorAll('a[data-id="d-1"]')).toHaveLength(1)
  expect(container.querySelector('[aria-label="상단 고정됨"]')).toBeNull()
})

test('고정된 것이 없으면 「고정」 묶음을 그리지 않는다', () => {
  const container = render()
  expect(container.querySelector('[aria-label="고정"]')).toBeNull()
})

test('임원은 고정 묶음의 잠긴 문서 줄에서도 「고정 해제」를 고를 수 있다', async () => {
  auth.user!.role = 'exec'
  try {
    api.mockImplementation((path: string) =>
      Promise.resolve(path === '/docs/d-1' ? { id: 'd-1', pinned_at: null } : pinnedTree),
    )
    const container = render(newClient(), pinnedTree)
    const items = openMenu(container.querySelector('[aria-label="고정"] a[data-drag="doc"]')!)
    expect(items).toContain('고정 해제')
    expect(items).not.toContain('이름 변경')
    const unpin = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (el) => el.textContent === '고정 해제',
    )!
    act(() => unpin.click())
    await act(async () => {})
    expect(api).toHaveBeenCalledWith('/docs/d-1', {
      method: 'PATCH',
      body: JSON.stringify({ pinned: false }),
    })
    expect(toast.success).toHaveBeenCalledWith('취업규칙 문서 고정을 해제했습니다.')
  } finally {
    auth.user!.role = 'member'
  }
})

test('사원에게는 고정 메뉴가 없다', () => {
  const container = render(newClient(), pinnedTree)
  expect(openMenu(container.querySelector('a[data-drag="folder"]')!)).not.toContain('고정 해제')
})

test('접힌 조상 아래의 고정 폴더는 묶음 맨 위에 진짜 폴더 줄로 나와 바로 펼치고, 원래 자리에는 없다', () => {
  // 펼침 기억은 모듈 전역이라 앞 테스트와 겹치지 않는 id 를 쓴다.
  const nested = {
    folders: [
      { ...tree.folders[0], id: 'p-top', title: '상위' },
      {
        ...tree.folders[0],
        id: 'p-sub',
        parent_id: 'p-top',
        title: '하위',
        pinned_at: '2026-12-02T00:00:00Z',
      },
    ],
    docs: [],
  } as unknown as DocTreeData
  const container = render(newClient(), nested)
  const group = container.querySelector('[role="group"][aria-label="고정"]')!
  const sub = () => group.querySelector('[data-drop="p-sub"] > [data-row] button[aria-expanded]')!
  expect(sub().getAttribute('aria-expanded')).toBe('false')
  act(() => (sub() as HTMLButtonElement).click())
  expect(sub().getAttribute('aria-expanded')).toBe('true')
  // 원래 부모를 펼쳐도 그 아래에는 없다.
  const top = container.querySelector<HTMLButtonElement>(
    '[data-drop="p-top"] > [data-row] button[aria-expanded]',
  )!
  if (top.getAttribute('aria-expanded') === 'false') act(() => top.click())
  expect(container.querySelector('[data-drop="p-top"] [data-drop="p-sub"]')).toBeNull()
  expect(container.querySelectorAll('[data-drop="p-sub"]')).toHaveLength(1)
})

test('메뉴의 「위로 이동」은 사이드바 형제 순서에서 한 칸 올려 그 종류만 보낸다', async () => {
  const ordered = {
    folders: [{ ...tree.folders[0], id: 'o-1' }],
    docs: [
      { id: 'o-a', folder_id: 'o-1', title: '가', updated_at: '2026-11-16T00:00:00Z', sort: 0 },
      { id: 'o-b', folder_id: 'o-1', title: '나', updated_at: '2026-11-16T00:00:00Z', sort: 0 },
    ],
  } as unknown as DocTreeData
  api.mockImplementation(() => Promise.resolve(undefined))
  const container = render(newClient(), ordered)
  const toggle = container.querySelector<HTMLButtonElement>('[data-drop="o-1"] button[aria-expanded]')!
  if (toggle.getAttribute('aria-expanded') === 'false') act(() => toggle.click())

  // 맨 위 문서는 「위로 이동」이 없다.
  const first = openMenu(container.querySelector('a[data-id="o-a"]')!)
  expect(first).toContain('아래로 이동')
  expect(first).not.toContain('위로 이동')
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))

  const items = openMenu(container.querySelector('a[data-id="o-b"]')!)
  expect(items).toContain('위로 이동')
  expect(items).not.toContain('아래로 이동')
  const up = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === '위로 이동',
  )!
  act(() => up.click())
  await act(async () => {})
  expect(api).toHaveBeenCalledWith('/tree/order', {
    method: 'PUT',
    body: JSON.stringify({ parent_id: 'o-1', docs: ['o-b', 'o-a'] }),
  })
})

test('사원에게는 고정 안 된 폴더·문서 메뉴에도 「상단에 고정」이 없다', () => {
  const container = render(newClient(), lockedTree)
  expect(openMenu(container.querySelector('a[data-drag="folder"]')!)).not.toContain('상단에 고정')
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click())
  expect(openMenu(container.querySelector('a[data-drag="doc"]')!)).not.toContain('상단에 고정')
})

/** 트리 안 끌기 한 동작. jsdom 에 DataTransfer 가 없어 필요한 칸만 붙인다. */
function treeDrag(type: string, target: Element, clientY = 0) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clientY', { value: clientY })
  Object.defineProperty(e, 'dataTransfer', {
    value: {
      types: ['application/x-zenith-tree'],
      files: [],
      dropEffect: 'none',
      setData: () => {},
      setDragImage: () => {},
    },
  })
  act(() => {
    target.dispatchEvent(e)
  })
}

/** `moved` 를 끌어 `target` 줄의 `clientY` 에 놓는다. 줄은 모두 top 100, 높이 28 로 잰다. */
async function dragOnto(moved: Element, target: Element, clientY: number) {
  treeDrag('dragstart', moved)
  treeDrag('dragover', target, clientY)
  treeDrag('drop', target, clientY)
  await act(async () => {})
}

function withMouse(run: () => Promise<void>) {
  const media = window.matchMedia
  const rect = Element.prototype.getBoundingClientRect
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia
  Element.prototype.getBoundingClientRect = () => ({ top: 100, height: 28 }) as DOMRect
  api.mockImplementation(() => Promise.resolve(undefined))
  return run().finally(() => {
    window.matchMedia = media
    Element.prototype.getBoundingClientRect = rect
  })
}

const twoFolders = {
  folders: [
    { ...tree.folders[0], id: 'g-1', title: '가' },
    { ...tree.folders[0], id: 'g-2', title: '나' },
  ],
  docs: [],
} as unknown as DocTreeData
const link = (c: HTMLElement, id: string) => c.querySelector(`a[data-id="${id}"]`)!

test('형제 폴더 줄 가운데에 놓으면 그 안으로 옮긴다', () =>
  withMouse(async () => {
    const container = render(newClient(), twoFolders)
    await dragOnto(link(container, 'g-2'), link(container, 'g-1'), 114)
    expect(api).toHaveBeenCalledWith('/folders/g-2', {
      method: 'PATCH',
      body: JSON.stringify({ parent_id: 'g-1' }),
    })
    expect(api).not.toHaveBeenCalledWith('/tree/order', expect.anything())
  }))

test('형제 폴더 줄 위 1/4 에 놓으면 그 앞에 끼우고 폴더만 보낸다', () =>
  withMouse(async () => {
    const container = render(newClient(), twoFolders)
    await dragOnto(link(container, 'g-2'), link(container, 'g-1'), 102)
    expect(api).toHaveBeenCalledWith('/tree/order', {
      method: 'PUT',
      body: JSON.stringify({ parent_id: null, folders: ['g-2', 'g-1'] }),
    })
  }))

test('잠긴 문서는 다른 폴더로 옮기지 않고 같은 폴더 안 끼우기만 된다', () =>
  withMouse(async () => {
    const data = {
      folders: [
        { ...tree.folders[0], id: 'h-1', title: '가' },
        { ...tree.folders[0], id: 'h-2', title: '나' },
      ],
      docs: [
        { id: 'h-a', folder_id: 'h-1', title: '갑', updated_at: '2026-11-16T00:00:00Z', locked: true },
        { id: 'h-b', folder_id: 'h-1', title: '을', updated_at: '2026-11-16T00:00:00Z' },
      ],
    } as unknown as DocTreeData
    const container = render(newClient(), data)
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-drop="h-1"] button[aria-expanded]',
    )!
    if (toggle.getAttribute('aria-expanded') === 'false') act(() => toggle.click())

    await dragOnto(link(container, 'h-a'), link(container, 'h-2'), 114)
    expect(api).not.toHaveBeenCalled()

    await dragOnto(link(container, 'h-a'), link(container, 'h-b'), 120)
    expect(api).toHaveBeenCalledWith('/tree/order', {
      method: 'PUT',
      body: JSON.stringify({ parent_id: 'h-1', docs: ['h-b', 'h-a'] }),
    })
  }))
