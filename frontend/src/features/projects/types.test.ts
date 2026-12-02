import { describe, expect, it } from 'vitest'
import { projectAccessLabel, projectInput, projectPatch, type Project } from './types'

const project = (over: Partial<Project> = {}): Project => ({
  id: 'p',
  name: '이름',
  description: '설명',
  created_by: { id: 'u-1', name: '만든 이' },
  created_at: '2026-12-01T00:00:00Z',
  task_count: 0,
  done_count: 0,
  can_delete: true,
  min_role: 'member',
  allowed_users: [],
  allowed_teams: [],
  ...over,
})

describe('projectAccessLabel', () => {
  it('전원이면 제한이 없어 null 이다', () => {
    expect(projectAccessLabel(project())).toBeNull()
  })

  it('등급과 지정한 팀·사람 수를 한 줄로 말한다', () => {
    expect(projectAccessLabel(project({ min_role: 'exec' }))).toBe('열람: 임원')
    expect(
      projectAccessLabel(
        project({ min_role: 'exec', allowed_teams: ['t'], allowed_users: ['a', 'b'] }),
      ),
    ).toBe('열람: 임원 + 지정한 팀 1 · 사람 2')
    expect(projectAccessLabel(project({ min_role: 'lead', allowed_users: ['a'] }))).toBe(
      '열람: 팀장 이상 + 지정한 사람 1',
    )
  })
})

describe('projectInput', () => {
  it('전원이면 지정을 비우고, 아니면 중복을 빼 정렬한다', () => {
    const fields = {
      name: ' 이름 ',
      description: '',
      allowed_users: ['b', 'a', 'b'],
      allowed_teams: ['t'],
    }
    expect(projectInput({ ...fields, min_role: 'member' })).toMatchObject({
      name: '이름',
      allowed_users: [],
      allowed_teams: [],
    })
    expect(projectInput({ ...fields, min_role: 'exec' })).toMatchObject({
      allowed_users: ['a', 'b'],
      allowed_teams: ['t'],
    })
  })
})

describe('projectPatch', () => {
  const restricted = project({ min_role: 'exec', allowed_users: ['b', 'a'], allowed_teams: ['t'] })

  it('범위를 안 바꾸면 범위 세 칸이 요청에 없다', () => {
    expect(
      projectPatch(restricted, {
        name: '새 이름',
        description: '설명',
        min_role: 'exec',
        allowed_users: ['a', 'b'],
        allowed_teams: ['t'],
      }),
    ).toEqual({ name: '새 이름' })
  })

  it('can_delete 가 아니면 범위를 바꿔 보내도 범위 칸을 싣지 않는다', () => {
    const notMine = { ...restricted, can_delete: false }
    expect(
      projectPatch(notMine, {
        name: '새 이름',
        description: '설명',
        min_role: 'member',
        allowed_users: [],
        allowed_teams: [],
      }),
    ).toEqual({ name: '새 이름' })
  })

  it('전원 그대로면 저장된 지정이 남아 있어도 이름만 싣는다', () => {
    // API 로 직접 만들면 전원 + 지정이 남은 모양이 된다.
    const odd = project({ allowed_users: ['a'], allowed_teams: ['t'] })
    expect(
      projectPatch(odd, {
        name: '새 이름',
        description: '설명',
        min_role: 'member',
        allowed_users: ['a'],
        allowed_teams: ['t'],
      }),
    ).toEqual({ name: '새 이름' })
  })

  it('전원에서 제한으로 바꾸면 등급과 지정이 같이 실린다', () => {
    expect(
      projectPatch(project(), {
        name: '이름',
        description: '설명',
        min_role: 'lead',
        allowed_users: ['b', 'a'],
        allowed_teams: ['t'],
      }),
    ).toEqual({ min_role: 'lead', allowed_users: ['a', 'b'], allowed_teams: ['t'] })
  })

  it('중복이 든 입력도 같은 값으로 본다', () => {
    expect(
      projectPatch(restricted, {
        name: '이름',
        description: '설명',
        min_role: 'exec',
        allowed_users: ['a', 'b', 'a'],
        allowed_teams: ['t', 't'],
      }),
    ).toEqual({})
  })

  it('전원으로 바꾸면 지정이 비워진다', () => {
    expect(
      projectPatch(restricted, {
        name: '이름',
        description: '설명',
        min_role: 'member',
        allowed_users: ['a', 'b'],
        allowed_teams: ['t'],
      }),
    ).toEqual({ min_role: 'member', allowed_users: [], allowed_teams: [] })
  })

  it('바뀐 지정만 싣는다', () => {
    expect(
      projectPatch(restricted, {
        name: '이름',
        description: '설명',
        min_role: 'exec',
        allowed_users: ['a', 'b'],
        allowed_teams: ['t', 'u'],
      }),
    ).toEqual({ allowed_teams: ['t', 'u'] })
  })
})
