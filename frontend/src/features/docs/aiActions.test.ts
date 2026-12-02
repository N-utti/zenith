import { describe, expect, it } from 'vitest'
import { aiUseLabel, GROUNDED_ACTIONS, QUICK_ACTIONS } from './aiActions'

describe('aiUseLabel', () => {
  it('문서 안 AI 동작은 팝오버 칩과 같은 이름이다', () => {
    for (const action of [...QUICK_ACTIONS, ...GROUNDED_ACTIONS]) {
      expect(aiUseLabel(action.id)).toBe(action.label)
    }
    expect(aiUseLabel('polish')).toBe('문장 다듬기')
  })

  it('옆 패널의 질문·팩트체크는 탭 이름이다', () => {
    expect(aiUseLabel('ask')).toBe('AI 질문')
    expect(aiUseLabel('check')).toBe('팩트체크')
  })

  it('모르는 kind 는 그대로 보인다', () => {
    expect(aiUseLabel('rewrite')).toBe('rewrite')
  })
})
