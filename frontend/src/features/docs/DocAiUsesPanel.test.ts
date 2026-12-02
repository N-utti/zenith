import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { ToastContext, type ToastApi } from '@/components/ui/ToastContext'
import { DocAiUsesPanel } from './DocAiUsesPanel'

const api = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), api }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() } satisfies ToastApi

let root: Root | undefined
afterEach(() => act(() => root?.unmount()))

test('남의 기록은 펼칠 수 없고 내 기록은 누르면 질문과 결과 글이 보인다', async () => {
  api.mockResolvedValue({
    items: [
      {
        id: 'mine',
        kind: 'ask',
        user: { id: 'u-1', name: '진수연' },
        created_at: '2026-12-02T01:00:00Z',
        mine: true,
        question: '휴가 규정은?',
        result: '연차는 15일입니다.',
      },
      {
        id: 'other',
        kind: 'summarize',
        user: { id: 'u-4', name: '장지윤' },
        created_at: '2026-12-02T00:00:00Z',
        mine: false,
        question: null,
        result: null,
      },
    ],
  })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  root = createRoot(container)
  await act(async () =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          ToastContext,
          { value: toast },
          createElement(DocAiUsesPanel, { docId: 'd-1' }),
        ),
      ),
    ),
  )
  await vi.waitFor(() => expect(container.textContent).toContain('장지윤'))
  expect(api).toHaveBeenCalledWith('/docs/d-1/ai-uses')

  // 남의 기록은 버튼이 아니다. 펼칠 결과가 없다.
  const buttons = [...container.querySelectorAll('button[aria-expanded]')]
  expect(buttons).toHaveLength(1)
  expect(buttons[0].textContent).toContain('진수연')
  expect(container.querySelector('li:nth-child(2) button')).toBeNull()
  expect(container.textContent).toContain('요약')

  expect(container.textContent).not.toContain('연차는 15일입니다.')
  await act(async () => (buttons[0] as HTMLButtonElement).click())
  expect(buttons[0].getAttribute('aria-expanded')).toBe('true')
  const body = container.querySelector(`#${CSS.escape(buttons[0].getAttribute('aria-controls')!)}`)
  expect(body?.textContent).toContain('휴가 규정은?')
  expect(body?.textContent).toContain('연차는 15일입니다.')
})
