import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { expect, test, vi } from 'vitest'
import { DOC_DRAG_TYPE } from '@/features/docs/types'
import { MentionText } from '@/features/people/MentionText'
import { ChatSocketContext } from './ChatSocketContext'
import { Composer } from './Composer'
import { getDraft } from './drafts'
import { DocCard } from './MessageList'
import type { ChatSocket } from './useChatSocket'

// 문서 카드는 문서 상세를 조회한다. d-gone 은 못 보는 문서, d-trash 는 휴지통, d-wait 은 아직 조회 중이다.
// 문서 고르는 창과 글 속 문서 칩은 트리(내가 볼 수 있는 문서)를 읽는다.
vi.mock('@/features/docs/api', async (original) => ({
  ...(await original<typeof import('@/features/docs/api')>()),
  useTree: () => ({
    data: {
      folders: [],
      docs: ['d-1', 'd-2', 'd-gone', 'd-wait'].map((id, i) => ({
        id,
        title: `문서 ${id}`,
        folder_id: 'f-1',
        locked: false,
        updated_at: `2026-12-0${i + 1}T00:00:00Z`,
      })),
    },
  }),
  useDoc: (id: string) => {
    if (id === 'd-gone') return { data: undefined, isPending: false, isError: true }
    if (id === 'd-wait') return { data: undefined, isPending: true, isError: false }
    const deleted_at = id === 'd-trash' ? '2026-10-27T00:00:00Z' : null
    return {
      data: { title: '3분기 계획', updated_at: '2026-10-27T00:00:00Z', deleted_at },
      isPending: false,
      isError: false,
    }
  },
}))

// @ 자동완성은 동료 목록 쿼리를 부른다. 여기서 보는 건 입력값이 어디 남느냐뿐이라 맨 textarea 로 바꾼다.
vi.mock('@/features/people/MentionTextarea', () => ({
  MentionTextarea: ({
    value,
    onValueChange,
    onKeyDown,
    inputRef,
  }: {
    value: string
    onValueChange: (next: string) => void
    onKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement>
    inputRef?: React.Ref<HTMLTextAreaElement>
  }) =>
    createElement('textarea', {
      ref: inputRef,
      value,
      onKeyDown,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => onValueChange(e.target.value),
    }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sendMessage = vi.fn(() => true)
const socket = { connected: true, sendMessage } as unknown as ChatSocket

function type(container: HTMLElement, text: string) {
  const box = container.querySelector('textarea')!
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(box, text)
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

test('다른 방에 다녀와도 쓰던 글이 남고, 보내면 사라진다', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const show = (id: string) =>
    act(() =>
      root.render(
        createElement(
          ChatSocketContext,
          { value: socket },
          createElement(Composer, {
            key: id,
            channelId: id,
            channelName: id,
            hash: true,
            mentionCandidates: [],
            onTyping: () => {},
          }),
        ),
      ),
    )
  const box = () => container.querySelector('textarea')!.value

  show('a')
  act(() => type(container, '회의 몇 시'))
  show('b')
  expect(box()).toBe('')
  show('a')
  expect(box()).toBe('회의 몇 시')

  // 끊겨서 못 보내면 글도 초안도 그대로다.
  sendMessage.mockReturnValueOnce(false)
  act(() => container.querySelector('form')!.requestSubmit())
  expect(box()).toBe('회의 몇 시')
  expect(getDraft('a')).toBe('회의 몇 시')

  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).toHaveBeenLastCalledWith('a', {
    body: '회의 몇 시',
    attachments: undefined,
  })
  expect(getDraft('a')).toBe('')
  act(() => root.unmount())
})

test('파일을 붙여 넣거나 창에 끌어 놓으면 첨부로 올라가고, 글이 같이 든 붙여넣기는 글로 둔다', async () => {
  const upload = vi
    .spyOn(await import('./api'), 'uploadAttachment')
    .mockImplementation((_channel, file) =>
      Promise.resolve({
        url: `/f/${file.name}`,
        name: file.name,
        size: file.size,
        content_type: null,
      }),
    )
  const container = document.createElement('div')
  const root = createRoot(container)
  act(() =>
    root.render(
      createElement(
        ChatSocketContext,
        { value: socket },
        createElement(Composer, {
          channelId: 'a',
          channelName: 'a',
          hash: true,
          mentionCandidates: [],
          onTyping: () => {},
        }),
      ),
    ),
  )
  const carry = (type: string, key: string, name: string, types: string[]) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, key, {
      value: { files: [new File(['x'], name)], types, getData: () => '' },
    })
    return event
  }

  const pasted = carry('paste', 'clipboardData', '캡처.png', ['Files'])
  await act(async () => void container.querySelector('textarea')!.dispatchEvent(pasted))
  expect(pasted.defaultPrevented).toBe(true)
  // 사진은 이름이 아니라 작은 그림으로 보인다.
  // 파일 읽기는 올리기가 끝난 뒤 따로 돈다. 그 사이의 상태 변경까지 act 안에서 받는다.
  await act(() => new Promise((done) => setTimeout(done, 50)))
  const preview = container.querySelector('img')!
  expect(preview.alt).toBe('캡처.png')
  // 서버 주소가 아니라 고른 파일을 읽은 것이다. 서버는 안 보낸 파일을 내주지 않는다.
  expect(preview.src.startsWith('data:')).toBe(true)

  const cells = carry('paste', 'clipboardData', '표.png', ['text/plain', 'Files'])
  await act(async () => void container.querySelector('textarea')!.dispatchEvent(cells))
  expect(cells.defaultPrevented).toBe(false)

  await act(
    async () => void window.dispatchEvent(carry('drop', 'dataTransfer', '보고서.pdf', ['Files'])),
  )
  expect(container.textContent).toContain('보고서.pdf')
  expect(upload).toHaveBeenCalledTimes(2)

  // 대화 속 그림처럼 화면 안에서 끌기 시작한 것은 놓아도 올리지 않는다.
  window.dispatchEvent(new Event('dragstart'))
  await act(
    async () => void window.dispatchEvent(carry('drop', 'dataTransfer', '다시.png', ['Files'])),
  )
  window.dispatchEvent(new Event('dragend'))
  expect(upload).toHaveBeenCalledTimes(2)

  // 뒤의 첨부를 끌어 앞의 첨부 위로 가져가면 순서가 바뀌고, 그 순서대로 나간다.
  const items = container.querySelectorAll('li[draggable="true"]')
  const drag = (type: string, target: Element, clientX = 0) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: { setData: () => {}, types: ['application/x-zenith-attachment'] },
    })
    Object.defineProperty(event, 'clientX', { value: clientX })
    act(() => void target.dispatchEvent(event))
  }
  drag('dragstart', items[1])
  // 가운데를 넘기 전에는 그대로다(jsdom 의 칸은 전부 0 에 있다).
  drag('dragover', items[0], 1)
  expect(container.querySelector('li')!.querySelector('img')).not.toBeNull()
  drag('dragover', items[0], -1)
  drag('dragend', items[1])
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).toHaveBeenLastCalledWith('a', {
    body: '',
    attachments: [
      expect.objectContaining({ name: '보고서.pdf' }),
      expect.objectContaining({ name: '캡처.png' }),
    ],
  })

  act(() => root.unmount())
  upload.mockRestore()
})

test('Tab 을 누르면 쓰던 글 앞에 /ai 가 붙고, 이미 붙어 있으면 초점 이동을 막지 않는다', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  act(() =>
    root.render(
      createElement(
        ChatSocketContext,
        { value: socket },
        createElement(Composer, {
          channelId: 'tab',
          channelName: 'tab',
          hash: true,
          mentionCandidates: [],
          onTyping: () => {},
        }),
      ),
    ),
  )
  const box = container.querySelector('textarea')!
  const tab = (init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
      ...init,
    })
    act(() => void box.dispatchEvent(event))
    return event.defaultPrevented
  }

  expect(tab()).toBe(true)
  expect(box.value).toBe('/ai ')
  expect(getDraft('tab')).toBe('/ai ')
  // 두 번째 Tab 은 원래대로 다음 칸으로 간다.
  expect(tab()).toBe(false)
  expect(box.value).toBe('/ai ')

  act(() => type(container, '  연차 며칠 남았어'))
  expect(tab({ shiftKey: true })).toBe(false)
  expect(tab()).toBe(true)
  expect(box.value).toBe('/ai 연차 며칠 남았어')
  // 입력칸 위에 `/ai` 칩이 덮인다.
  expect(container.querySelector('[aria-hidden] span')?.textContent).toBe('/ai')

  // `/a` 까지 친 것은 앞에 덧붙이지 않고 이어서 채운다.
  act(() => type(container, '/a'))
  expect(container.querySelector('[aria-hidden] span')).toBeNull()
  expect(tab()).toBe(true)
  expect(box.value).toBe('/ai ')
  act(() => root.unmount())
})

test('문서 주소만 붙여 넣으면 카드가 붙고, 글과 함께 doc_ref 로 나간다', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          ChatSocketContext,
          { value: socket },
          createElement(Composer, {
            channelId: 'a',
            channelName: 'a',
            hash: true,
            mentionCandidates: [],
            onTyping: () => {},
          }),
        ),
      ),
    ),
  )
  const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { files: [], types: ['text/plain'], getData: () => text },
    })
    act(() => void container.querySelector('textarea')!.dispatchEvent(event))
    return event
  }
  const box = () => container.querySelector('textarea')!.value
  const sendButton = () => container.querySelector<HTMLButtonElement>('[aria-label="보내기"]')!

  // 글 속에 섞인 주소는 글로 둔다.
  expect(paste(`이거 보세요 ${location.origin}/docs/d-1`).defaultPrevented).toBe(false)
  // 문서 목록 주소는 문서 하나가 아니다.
  expect(paste(`${location.origin}/docs`).defaultPrevented).toBe(false)
  // 문서 id 로 쓸 수 없는 글자는 카드로 달지 않는다.
  expect(paste(`${location.origin}/docs/a%2Fb`).defaultPrevented).toBe(false)

  expect(paste(`  ${location.origin}/docs/d-1  `).defaultPrevented).toBe(true)
  expect(container.textContent).toContain('3분기 계획')
  // 서버는 글 없는 카드를 거절한다. 버튼은 눌리고, 누르면 이유를 알린다. 글을 치면 문구가 사라진다.
  sendMessage.mockClear()
  expect(sendButton().disabled).toBe(false)
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).not.toHaveBeenCalled()
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(
    '문서 카드만으로는 보낼 수 없습니다. 한 줄 글을 같이 써 주세요.',
  )
  act(() => type(container, '검토 부탁드립니다'))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).toHaveBeenLastCalledWith('a', {
    body: '검토 부탁드립니다',
    attachments: undefined,
    doc_ref: 'd-1',
  })
  expect(container.textContent).not.toContain('3분기 계획')

  // 떼면 주소가 글로 돌아온다. 문서 주소를 링크 글로 보내는 길이다.
  paste(`${location.origin}/docs/d-1`)
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="문서 카드 떼기"]')!.click())
  expect(container.textContent).not.toContain('3분기 계획')
  expect(box()).toBe(`${location.origin}/docs/d-1`)
  act(() => type(container, ''))

  // 조회 중에는 글이 있어도 못 보낸다. 서버가 카드를 거절하면 비운 글이 사라진다.
  act(() => type(container, '확인'))
  paste(`${location.origin}/docs/d-wait`)
  expect(sendButton().disabled).toBe(true)
  sendMessage.mockClear()
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).not.toHaveBeenCalled()

  // 다른 문서를 붙여 넣으면 카드가 바뀌고 앞 주소는 글로 돌아온다.
  paste(`${location.origin}/docs/d-1`)
  expect(box()).toBe(`확인 ${location.origin}/docs/d-wait`)
  expect(sendButton().disabled).toBe(false)
  act(() => type(container, '참고'))
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="문서 카드 떼기"]')!.click())
  act(() => type(container, '참고'))

  // 열 수 없는 문서(못 보는 문서·휴지통)면 카드를 떼고 주소를 글 끝에 되돌린다.
  for (const id of ['d-gone', 'd-trash']) {
    act(() => type(container, '참고'))
    paste(`${location.origin}/docs/${id}`)
    expect(box()).toBe(`참고 ${location.origin}/docs/${id}`)
    expect(container.querySelector('[aria-label="문서 카드 떼기"]')).toBeNull()
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('카드 대신 주소로')
  }

  act(() => root.unmount())
})

function mountComposer(channelId: string) {
  // 초점을 보려면 문서에 붙어 있어야 한다.
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          ChatSocketContext,
          { value: socket },
          createElement(Composer, {
            channelId,
            channelName: channelId,
            hash: true,
            mentionCandidates: [],
            onTyping: () => {},
          }),
        ),
      ),
    ),
  )
  return {
    container,
    box: () => container.querySelector('textarea')!,
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
}

test('문서 붙이기 버튼으로 고른 문서가 카드로 달려 doc_ref 로 나가고, 앞 카드는 바꾼다', () => {
  const { container, box, unmount } = mountComposer('pick')
  const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { files: [], types: ['text/plain'], getData: () => text },
    })
    act(() => void box().dispatchEvent(event))
  }
  const pick = (title: string) => {
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="문서 붙이기"]')!.click())
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
      el.textContent?.includes(title),
    )!
    act(() => option.click())
  }
  const card = () => container.querySelector('[aria-label="문서 카드 떼기"]')

  // 붙여 넣은 카드와 같은 문서를 고르면 그대로다(주소 글과 카드가 같은 문서로 겹치지 않는다).
  paste(`${location.origin}/docs/d-1`)
  pick('문서 d-1')
  expect(card()).not.toBeNull()
  expect(box().value).toBe('')

  // 붙여 넣은 주소로 단 카드를 고르기로 바꾸면 그 주소는 글로 돌아온다(붙여넣기와 같은 규칙).
  pick('문서 d-2')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(card()).not.toBeNull()
  expect(box().value).toBe(`${location.origin}/docs/d-1`)
  // 고른 뒤 초점은 입력칸으로 돌아온다.
  expect(document.activeElement).toBe(box())

  // 고르기로 단 카드는 되돌릴 글이 없어 그냥 바뀐다. 떼도 글은 그대로다.
  act(() => type(container, '검토 부탁'))
  pick('문서 d-1')
  expect(box().value).toBe('검토 부탁')
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).toHaveBeenLastCalledWith('pick', {
    body: '검토 부탁',
    attachments: undefined,
    doc_ref: 'd-1',
  })
  pick('문서 d-2')
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="문서 카드 떼기"]')!.click())
  expect(card()).toBeNull()
  expect(box().value).toBe('')

  // 고른 카드도 조회 중에는 글이 있어도 못 보낸다.
  act(() => type(container, '확인'))
  pick('문서 d-wait')
  expect(container.querySelector<HTMLButtonElement>('[aria-label="보내기"]')!.disabled).toBe(true)
  sendMessage.mockClear()
  act(() => container.querySelector('form')!.requestSubmit())
  expect(sendMessage).not.toHaveBeenCalled()

  // 열 수 없는 문서면 「링크 복사」 와 같은 주소를 만들어 글로 넣는다.
  pick('문서 d-gone')
  expect(card()).toBeNull()
  expect(box().value).toBe(`확인 ${location.origin}/docs/d-gone`)
  unmount()
})

test('사이드바 문서 줄을 입력창에 끌어 놓으면 카드가 달리고, 파일 놓기는 그대로 첨부로 간다', async () => {
  const upload = vi.spyOn(await import('./api'), 'uploadAttachment').mockResolvedValue({
    url: '/f/a.pdf',
    name: 'a.pdf',
    size: 1,
    content_type: null,
  })
  const { container, box, unmount } = mountComposer('drop')
  const form = container.querySelector('form')!
  const drag = (type: string, types: string[], data = '') => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types,
        files: types.includes('Files') ? [new File(['x'], 'a.pdf')] : [],
        getData: (kind: string) => (kind === DOC_DRAG_TYPE ? data : ''),
      },
    })
    act(() => void box().dispatchEvent(event))
    return event
  }
  const doc = [DOC_DRAG_TYPE, 'text/uri-list', 'text/plain']
  const hint = '여기에 놓으면 이 대화에 문서가 붙습니다.'

  // 문서를 끄는 동안만 입력창을 「오른쪽에 열기」 칸(z-30) 위로 올린다.
  expect(form.className).not.toContain('z-40')
  drag('dragstart', doc)
  expect(form.className).toContain('z-40')
  // 입력창 밖으로 나가면 안내를 거둔다.
  drag('dragover', doc)
  expect(form.textContent).toContain(hint)
  const leave = new Event('dragleave', { bubbles: true })
  Object.defineProperty(leave, 'relatedTarget', { value: null })
  act(() => void form.dispatchEvent(leave))
  expect(form.textContent).not.toContain(hint)
  // Esc 로 그만두면 끌던 줄에서 dragend 가 온다. 안내도 층도 거둔다.
  drag('dragover', doc)
  drag('dragend', doc)
  expect(form.textContent).not.toContain(hint)
  expect(form.className).not.toContain('z-40')

  expect(drag('dragover', doc).defaultPrevented).toBe(true)
  expect(form.textContent).toContain(hint)
  // 잘못된 id 는 무시한다. 주소 글자도 입력칸에 떨어지지 않는다.
  expect(drag('drop', doc, '../x').defaultPrevented).toBe(true)
  expect(form.textContent).not.toContain('문서가 붙습니다')
  expect(container.querySelector('[aria-label="문서 카드 떼기"]')).toBeNull()

  drag('drop', doc, 'd-2')
  expect(container.querySelector('[aria-label="문서 카드 떼기"]')).not.toBeNull()
  expect(box().value).toBe('')

  // 시작하자마자 취소된 끌기(트리가 옮기는 중)는 dragend 가 안 온다. 그 뒤의 파일 놓기를 막지 않는다.
  const cancel = (e: Event) => e.preventDefault()
  window.addEventListener('dragstart', cancel, { capture: true })
  drag('dragstart', doc)
  window.removeEventListener('dragstart', cancel, { capture: true })
  expect(form.className).not.toContain('z-40')

  // 파일은 입력창에 놓아도 창 전체의 파일 놓기가 받는다.
  expect(drag('dragover', ['Files']).defaultPrevented).toBe(true)
  expect(form.textContent).not.toContain('문서가 붙습니다')
  drag('drop', ['Files'])
  await act(() => new Promise((done) => setTimeout(done, 0)))
  expect(upload).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain('a.pdf')
  unmount()
  upload.mockRestore()
})

test('문서 카드와 채팅 글 속 문서 칩: 넓은 화면은 오른쪽에, 좁으면 이동, 수식 키는 브라우저, 미리보기는 안 옮긴다', () => {
  let wide = true
  vi.stubGlobal('matchMedia', () => ({ matches: wide }))
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  let shown = 0
  const show = (element: React.ReactNode) =>
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          // 매번 새 라우터로 채팅 화면에서 다시 시작한다.
          { key: shown++, initialEntries: ['/chat/a'] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: '/chat/:channelId', element }),
            createElement(Route, {
              path: '/docs/:docId',
              element: createElement(() => `문서 화면${useLocation().search}`),
            }),
          ),
        ),
      ),
    )
  // jsdom 은 링크 이동을 못 한다. React 가 막았는지만 적어 두고 기본 동작은 끈다.
  let prevented = false
  const record = (e: Event) => {
    prevented = e.defaultPrevented
    e.preventDefault()
  }
  window.addEventListener('click', record)
  const click = (init: MouseEventInit = {}) => {
    sessionStorage.clear()
    act(
      () =>
        void container.querySelector('a')!.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            ...init,
          }),
        ),
    )
    return sessionStorage.getItem('zenith.splitDoc')
  }

  for (const element of [
    createElement(DocCard, { docId: 'd-1' }),
    createElement(MentionText, {
      body: `참고 ${location.origin}/docs/d-1`,
      names: new Set<string>(),
      docsAside: true,
    }),
  ]) {
    wide = true
    show(element)
    expect(click()).toBe('d-1')
    expect(container.textContent).not.toBe('문서 화면')
    expect(click({ ctrlKey: true })).toBeNull()
    expect(prevented).toBe(false)
    wide = false
    expect(click()).toBeNull()
    expect(container.textContent).toBe('문서 화면')
  }

  // 입력창의 미리보기 카드: 넓으면 오른쪽에 열고, 좁아도 쓰던 글을 두고 떠나지 않는다.
  show(createElement(DocCard, { docId: 'd-1', preview: true }))
  wide = true
  expect(click()).toBe('d-1')
  wide = false
  expect(click()).toBeNull()
  expect(prevented).toBe(true)
  expect(container.textContent).not.toBe('문서 화면')
  // 카드를 입력칸으로 끌어도 주소 글자가 떨어지지 않는다.
  expect(container.querySelector('a')!.getAttribute('draggable')).toBe('false')

  // 좁은 화면에서 글 속 칩으로 옮길 때는 댓글로 가는 주소를 그대로 둔다.
  wide = false
  show(
    createElement(MentionText, {
      body: `${location.origin}/docs/d-1?comment=c-1`,
      names: new Set<string>(),
      docsAside: true,
    }),
  )
  click()
  expect(container.textContent).toBe('문서 화면?comment=c-1')

  // 댓글 등 채팅 밖의 칩은 그대로 그 문서로 옮긴다.
  wide = true
  show(
    createElement(MentionText, {
      body: `${location.origin}/docs/d-1`,
      names: new Set<string>(),
    }),
  )
  expect(click()).toBeNull()
  expect(container.textContent).toBe('문서 화면')

  window.removeEventListener('click', record)
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
