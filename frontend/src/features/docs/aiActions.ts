import type { Schema } from '@/types'

/** 04 §8 `POST /ai/doc-action` 의 `action`. 자유 프롬프트는 계약에 없다. */
export type DocAction = Schema<'DocActionIn'>['action']

/** 문서 안 AI 의 동작 이름. 팝오버 칩(`InlineAiPopover`)과 AI 기록 탭(`DocAiUsesPanel`)이 같이 쓴다. */
export const QUICK_ACTIONS: { id: DocAction; label: string }[] = [
  { id: 'summarize', label: '요약' },
  { id: 'continue', label: '이어쓰기' },
  { id: 'polish', label: '문장 다듬기' },
  { id: 'table', label: '표로 정리' },
  { id: 'translate', label: '번역' },
]

/**
 * 근거 동작(백엔드 #385). 규정 전문·사내 자료를 근거로 대고 각주 카드(`citations`)를 준다.
 * 초안이 문서 전체를 다시 쓴 평문이라 삽입하지 않고 문장 단위로 보여 준다(groundedDraft.ts).
 */
export const GROUNDED_ACTIONS: { id: 'cite' | 'conform'; label: string }[] = [
  { id: 'cite', label: '근거 달기' },
  { id: 'conform', label: '규정에 맞게 수정' },
]

/** 옆 패널의 AI 질문·팩트체크 탭(`DocWorkspace` 의 탭 이름과 같다). */
const PANEL_USES = [
  { id: 'ask', label: 'AI 질문' },
  { id: 'check', label: '팩트체크' },
]

const USE_LABELS = new Map<string, string>(
  [...QUICK_ACTIONS, ...GROUNDED_ACTIONS, ...PANEL_USES].map((each) => [each.id, each.label]),
)

/** AI 사용 기록(`GET /docs/{id}/ai-uses`)의 `kind` 를 화면 이름으로. 모르는 값은 그대로 보인다. */
export const aiUseLabel = (kind: string) => USE_LABELS.get(kind) ?? kind
